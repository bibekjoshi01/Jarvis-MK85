import Foundation
import Speech
import AVFoundation

// JSON lines on stdin/stdout. No audio or transcripts are written to disk.
@MainActor
final class Voice: NSObject, AVSpeechSynthesizerDelegate {
    let synthesizer = AVSpeechSynthesizer()
    let engine = AVAudioEngine()
    var transcriber: SpeechTranscriber?
    var locale: Locale?
    var analyzer: SpeechAnalyzer?
    var stream: AsyncStream<AnalyzerInput>.Continuation?
    var results: Task<Void, Never>?
    var converter: AVAudioConverter?
    var format: AVAudioFormat?
    var pieces: [String: String] = [:]
    var listening = false
    var active = false
    var finishing = false
    var finishWaiters: [CheckedContinuation<Void, Never>] = []
    var started = Date()
    var lastSpeech = Date()
    var speechDuration = 0.0
    var noise = 0.002
    var timer: Timer?
    var turnID = 0
    var generation = 0
    var tapped = false

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    func emit(_ type: String, _ fields: [String: Any] = [:]) {
        let data = try! JSONSerialization.data(withJSONObject: fields.merging(["type": type]) { _, new in new })
        FileHandle.standardOutput.write(data + Data([10]))
    }

    func prepare() async throws {
        guard SpeechTranscriber.isAvailable,
              let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US")) else {
            throw failure("On-device English recognition is unavailable on this Mac.")
        }
        let module = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        let status = await AssetInventory.status(forModules: [module])
        guard status != .unsupported else { throw failure("On-device English speech assets are unsupported on this Mac.") }
        if status != .installed {
            emit("status", ["message": "Downloading Apple's English speech model (one time)…"])
            if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) {
                try await request.downloadAndInstall()
            }
        }
        self.locale = locale
        transcriber = module
        guard let best = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [module]) else {
            throw failure("No compatible speech audio format.")
        }
        format = best
        emit("ready")
    }

    func begin(source: AVAudioFormat? = nil, id: Int = 0) async throws {
        if finishing { await withCheckedContinuation { finishWaiters.append($0) } }
        guard !listening else { return }
        guard let locale, let format else { throw failure("Speech engine is not ready.") }
        let transcriber = SpeechTranscriber(locale: locale, preset: .progressiveTranscription)
        self.transcriber = transcriber
        if let source { converter = AVAudioConverter(from: source, to: format) }
        if source == nil && !tapped {
            let permission = AVCaptureDevice.authorizationStatus(for: .audio)
            let granted: Bool
            if permission == .notDetermined { granted = await AVCaptureDevice.requestAccess(for: .audio) }
            else { granted = permission == .authorized }
            guard granted else { throw failure("Microphone access denied. Enable your terminal / Jarvis in System Settings → Privacy & Security → Microphone, then retry.") }
            let input = engine.inputNode
            let source = input.outputFormat(forBus: 0)
            guard source.sampleRate > 0, source.channelCount > 0 else { throw failure("No microphone is available.") }
            converter = AVAudioConverter(from: source, to: format)
            guard converter != nil else { throw failure("Cannot convert microphone audio.") }
            input.installTap(onBus: 0, bufferSize: 2048, format: source) { [weak self] buffer, _ in
                // The tap's buffer is reused by CoreAudio; copy before crossing to the main actor.
                guard let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength) else { return }
                copy.frameLength = buffer.frameLength
                let src = UnsafeMutableAudioBufferListPointer(buffer.mutableAudioBufferList)
                let dst = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
                for i in 0..<src.count {
                    if let from = src[i].mData, let to = dst[i].mData { memcpy(to, from, Int(src[i].mDataByteSize)) }
                }
                Task { @MainActor in self?.audio(copy) }
            }
            tapped = true
            timer = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: true) { [weak self] _ in
                Task { @MainActor in await self?.tick() }
            }
        }
        if source == nil && !engine.isRunning { try engine.start() }
        converter?.reset()
        pieces = [:]
        active = false
        speechDuration = 0
        noise = 0.002
        started = Date()
        turnID = id
        generation += 1
        let token = generation
        let sequence = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .bufferingNewest(150))
        stream = sequence.continuation
        let next = SpeechAnalyzer(modules: [transcriber])
        analyzer = next
        results = Task {
            do {
                for try await result in transcriber.results {
                    guard token == generation else { return }
                    let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
                    pieces[String(result.range.start.value)] = text
                    emit("partial", ["text": transcript(), "id": id])
                }
            } catch {
                if token == generation { emit("error", ["message": error.localizedDescription]) }
            }
        }
        try await next.prepareToAnalyze(in: format)
        listening = true
        try await next.start(inputSequence: sequence.stream)
        emit("listening", ["id": id])
    }

    func transcript() -> String {
        pieces.sorted { (Int64($0.key) ?? 0) < (Int64($1.key) ?? 0) }.map(\.value).joined(separator: " ")
    }

    func audio(_ buffer: AVAudioPCMBuffer) {
        guard listening, let converter, let format else { return }
        let frames = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 64
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames) else { return }
        var consumed = false
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            if consumed { status.pointee = .noDataNow; return nil }
            consumed = true
            status.pointee = .haveData
            return buffer
        }
        guard error == nil, output.frameLength > 0 else { return }
        // Voice activity only ends a turn; speech recognition decides whether it contains words.
        if let samples = buffer.floatChannelData?[0] {
            var sum: Float = 0
            for i in 0..<Int(buffer.frameLength) { sum += samples[i] * samples[i] }
            let rms = Double(sqrt(sum / Float(buffer.frameLength)))
            let duration = Double(buffer.frameLength) / buffer.format.sampleRate
            if rms > max(0.012, noise * 3) {
                lastSpeech = Date()
                speechDuration += duration
                if speechDuration > 0.12 { active = true }
            } else if !active {
                noise = noise * 0.98 + min(rms, 0.02) * 0.02
            }
        }
        stream?.yield(AnalyzerInput(buffer: output))
    }

    func tick() async {
        guard listening, !finishing else { return }
        if (active && Date().timeIntervalSince(lastSpeech) > 1.2) || Date().timeIntervalSince(started) > 40 {
            await finish(send: true)
        }
    }

    func finish(send: Bool) async {
        guard let analyzer, !finishing else { return }
        finishing = true
        defer {
            finishing = false
            let waiting = finishWaiters
            finishWaiters = []
            for waiter in waiting { waiter.resume() }
        }
        listening = false
        if engine.isRunning { engine.pause() }
        if send && active { emit("status", ["message": "Recognizing…"]) }
        stream?.finish()
        stream = nil
        do {
            if send { try await analyzer.finalizeAndFinishThroughEndOfInput() }
            else { await analyzer.cancelAndFinishNow() }
            await results?.value
            let text = transcript().trimmingCharacters(in: .whitespacesAndNewlines)
            self.analyzer = nil
            results = nil
            if send && active && !text.isEmpty { emit("final", ["text": text, "id": turnID]) }
            else if send { emit("empty", ["id": turnID]) }
            else { emit("paused") }
        } catch {
            self.analyzer = nil
            emit("error", ["message": error.localizedDescription])
        }
    }

    func pause() async {
        if finishing { await withCheckedContinuation { finishWaiters.append($0) } }
        await finish(send: false)
        emit("paused")
    }

    func speak(_ text: String, voice: String?) async {
        await pause()
        synthesizer.stopSpeaking(at: .immediate)
        let utterance = utterance(text, voice: voice)
        emit("speaking")
        synthesizer.speak(utterance)
    }

    func utterance(_ text: String, voice: String?) -> AVSpeechUtterance {
        let utterance = AVSpeechUtterance(string: String(text.prefix(2400)))
        let daniel = AVSpeechSynthesisVoice.speechVoices().filter { $0.name == "Daniel" }
            .sorted { $0.quality.rawValue > $1.quality.rawValue }.first
        utterance.voice = voice.flatMap { AVSpeechSynthesisVoice(identifier: $0) }
            ?? daniel ?? AVSpeechSynthesisVoice(language: "en-GB")
        utterance.rate = 0.49
        return utterance
    }

    func synthesize(_ path: String) async throws {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            var file: AVAudioFile?
            var done = false
            synthesizer.write(utterance("Hello Jarvis. Your local voice is ready.", voice: nil)) { buffer in
                guard !done, let pcm = buffer as? AVAudioPCMBuffer else { return }
                if pcm.frameLength == 0 { done = true; continuation.resume(); return }
                do {
                    if file == nil { file = try AVAudioFile(forWriting: URL(fileURLWithPath: path), settings: pcm.format.settings) }
                    try file?.write(from: pcm)
                } catch { done = true; continuation.resume(throwing: error) }
            }
        }
        emit("synthesized")
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.emit("spoken") }
    }

    func close() async {
        timer?.invalidate()
        timer = nil
        synthesizer.stopSpeaking(at: .immediate)
        await pause()
        engine.stop()
        if tapped { engine.inputNode.removeTap(onBus: 0); tapped = false }
    }

    func failure(_ message: String) -> NSError { NSError(domain: "JarvisVoice", code: 1, userInfo: [NSLocalizedDescriptionKey: message]) }

    // File recognition exercises the same on-device engine without opening the microphone.
    func conversationFile(_ path: String) async throws {
        // Exercise conversion, progressive results, finalization and a second turn, with no microphone.
        for id in 0..<2 {
            let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
            if id == 1 {
                try await begin(source: file.processingFormat, id: -1)
                let cancelled = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 2048)!
                try file.read(into: cancelled)
                audio(cancelled)
                await pause()
                file.framePosition = 0
            }
            try await begin(source: file.processingFormat, id: id)
            while file.framePosition < file.length {
                let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 2048)!
                try file.read(into: buffer)
                audio(buffer)
                await Task.yield()
            }
            await finish(send: true)
        }
    }

    func transcribe(_ path: String) async throws {
        guard let transcriber else { return }
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        let result = Task { () throws -> String in
            var pieces: [String: String] = [:]
            for try await item in transcriber.results {
                pieces[String(item.range.start.value)] = String(item.text.characters)
            }
            return pieces.sorted { (Int64($0.key) ?? 0) < (Int64($1.key) ?? 0) }.map(\.value).joined(separator: " ")
        }
        try await analyzer.start(inputAudioFile: AVAudioFile(forReading: URL(fileURLWithPath: path)), finishAfterFile: true)
        emit("final", ["text": try await result.value, "id": 0])
    }
}

@main struct Main {
    @MainActor static func main() async {
        let voice = Voice()
        do {
            try await voice.prepare()
            if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--synthesize" {
                try await voice.synthesize(CommandLine.arguments[2])
                return
            }
            if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--transcribe" {
                try await voice.transcribe(CommandLine.arguments[2])
                return
            }
            if CommandLine.arguments.count == 3 && CommandLine.arguments[1] == "--conversation-file" {
                try await voice.conversationFile(CommandLine.arguments[2])
                return
            }
            for try await line in FileHandle.standardInput.bytes.lines {
                guard let data = line.data(using: .utf8),
                      let command = try JSONSerialization.jsonObject(with: data) as? [String: Any],
                      let type = command["type"] as? String else { continue }
                do {
                    switch type {
                    case "listen": try await voice.begin(id: command["id"] as? Int ?? 0)
                    case "pause": await voice.pause()
                    case "speak": await voice.speak(command["text"] as? String ?? "", voice: command["voice"] as? String)
                    case "stop": voice.synthesizer.stopSpeaking(at: .immediate); voice.emit("spoken")
                    default: break
                    }
                } catch { voice.emit("error", ["message": error.localizedDescription]) }
            }
        } catch { voice.emit("error", ["message": error.localizedDescription]) }
        await voice.close()
    }
}
