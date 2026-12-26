import Foundation
import JavaScriptCore

/// Conversion is local. Only the dedicated link action may fetch a document.
/// Neither pasted settings nor a selected JSON file can initiate a request.
enum BandLabImport {
    static let byteLimit = 256 * 1024
    static let tooLarge = "Choose a BandLab preset of 256 KB or less."
    private static let invalidLink = "Paste a BandLab effect preset link or its JSON settings."
    private static let unavailable = "The BandLab converter is missing from this copy of the app."

    struct Conversion: Decodable, Sendable {
        let name: String
        let controls: Controls
        let notes: [String]
    }

    struct Review: Sendable {
        let json: String
        let conversion: Conversion
    }

    static func text(_ data: Data) throws -> String {
        guard data.count <= byteLimit else { throw StudioError(tooLarge) }
        guard !data.contains(0), let text = String(data: data, encoding: .utf8) else {
            throw StudioError("The preset must contain UTF-8 text.")
        }
        return text.hasPrefix("\u{FEFF}") ? String(text.dropFirst()) : text
    }

    // Each synchronous operation owns its JavaScriptCore context. Never
    // evaluate user input, fetched data, or scripts from the selected file.
    private static func context() throws -> JSContext {
        guard let url = CompressedWriter.resources.url(forResource: "BandLabImport",
                                                        withExtension: "js", subdirectory: "Codecs"),
              let code = try? String(contentsOf: url, encoding: .utf8), let context = JSContext() else {
            throw StudioError(unavailable)
        }
        context.evaluateScript(code)
        guard context.exception == nil else { throw StudioError(unavailable) }
        return context
    }

    private static func call(_ function: String, arguments: [Any], in context: JSContext) throws -> JSValue {
        guard let converter = context.objectForKeyedSubscript(function), converter.isObject else {
            throw StudioError(unavailable)
        }
        let result = converter.call(withArguments: arguments)
        if let failure = context.exception {
            let message = failure.forProperty("message")?.toString() ?? "Couldn’t read these preset settings."
            throw StudioError(String(message.prefix(320)))
        }
        guard let result else { throw StudioError(unavailable) }
        return result
    }

    // Display-only names use the same table as the web converter. This
    // context stays on the main actor and never receives the preset JSON.
    @MainActor private static let labels = try? context()
    @MainActor static func effectLabel(_ slug: String) -> String {
        guard let labels, let result = try? call("effectLabel", arguments: [slug], in: labels),
              result.isString, let name = result.toString(), !name.isEmpty else { return slug }
        return name
    }

    static func convert(_ text: String, tempo: Double) throws -> Conversion {
        guard (20...300).contains(tempo) else { throw StudioError("Use a tempo from 20 to 300 BPM.") }
        guard text.utf8.count <= byteLimit else { throw StudioError(tooLarge) }
        if let object = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
           object["format"] != nil || object["controls"] != nil {
            throw StudioError("For an EffBandLab preset, use Import and select the original JSON file.")
        }
        let context = try context()
        let result = try call("convertBandLab", arguments: [text, tempo], in: context)
        guard let encoded = context.objectForKeyedSubscript("JSON")?.invokeMethod("stringify", withArguments: [result]),
              encoded.isString, let json = encoded.toString(),
              let converted = try? JSONDecoder().decode(Conversion.self, from: Data(json.utf8)),
              converted.controls.validForPreset else {
            throw StudioError("These effects could not be converted into supported settings.")
        }
        return converted
    }

    static func linkRequest(_ input: String) throws -> URLRequest {
        guard input.utf8.count <= byteLimit else { throw StudioError(tooLarge) }
        let result = try call("bandLabToken", arguments: [input], in: context())
        guard result.isString, let token = result.toString() else { throw StudioError(invalidLink) }
        return try request(token: token)
    }

    // Construct a fixed destination independently of the link parser. Never
    // forward the pasted URL, arbitrary paths, query items, or an HTTP origin.
    static func request(token: String) throws -> URLRequest {
        guard token.wholeMatch(of: #/[0-9a-fA-F]{32}(?:-[0-9a-fA-F]{32}){2}(?:-user)?/#) != nil,
              let url = URL(string: "https://www.bandlab.com/api/v1.3/effect-presets/" + token.lowercased()) else {
            throw StudioError(invalidLink)
        }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 12)
        request.httpMethod = "GET"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    static func configuration() -> URLSessionConfiguration {
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.urlCredentialStorage = nil
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 20
        return config
    }

    private final class PublicOnly: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask,
                        willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                        completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }

        func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge,
                        completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            let tls = challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust
            completionHandler(tls ? .performDefaultHandling : .cancelAuthenticationChallenge, nil)
        }
    }

    static func checkResponse(_ response: URLResponse, for request: URLRequest) throws {
        guard let http = response as? HTTPURLResponse, http.url == request.url else {
            throw StudioError("Unexpected response from BandLab.")
        }
        switch http.statusCode {
        case 200: break
        case 401, 403, 404, 410: throw StudioError("This BandLab preset is private, unavailable or no longer shared.")
        case 429: throw StudioError("BandLab received too many requests. Try again later.")
        case 300...399: throw StudioError("This link redirected. Copy a direct preset link from BandLab.")
        default: throw StudioError("BandLab could not return this preset. Try again later.")
        }
        guard http.expectedContentLength <= byteLimit else { throw StudioError(tooLarge) }
        guard http.mimeType == "application/json" else { throw StudioError("BandLab returned an unexpected file type.") }
    }

    private static func fetch(_ request: URLRequest) async throws -> String {
        let session = URLSession(configuration: configuration(), delegate: PublicOnly(), delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        do {
            let (bytes, response) = try await session.bytes(for: request)
            try checkResponse(response, for: request)
            var data = Data()
            for try await byte in bytes {
                guard data.count < byteLimit else { throw StudioError(tooLarge) }
                data.append(byte)
            }
            return try text(data)
        } catch let error as URLError {
            try Task.checkCancellation()
            switch error.code {
            case .timedOut: throw StudioError("BandLab took too long to respond. Try again.")
            case .notConnectedToInternet: throw StudioError("Connect to the internet or import a saved BandLab JSON file.")
            default: throw StudioError("Couldn’t reach the public BandLab preset. Check the link or import JSON.")
            }
        }
    }

    /// File reads and tempo revisions always supply local JSON. An explicit
    /// review of a pasted link is the sole entry point for the network path.
    static func review(input: String, localJSON: String?, tempo: Double) async throws -> Review {
        try Task.checkCancellation()
        guard (20...300).contains(tempo) else { throw StudioError("Use a tempo from 20 to 300 BPM.") }
        let json: String
        if let localJSON {
            json = localJSON
        } else {
            guard input.utf8.count <= byteLimit else { throw StudioError(tooLarge) }
            let trimmed = input.trimmingCharacters(in: NamedPreset.whitespace)
            if trimmed.hasPrefix("{") || trimmed.hasPrefix("[") {
                json = trimmed
            } else {
                json = try await fetch(linkRequest(trimmed))
            }
        }
        try Task.checkCancellation()
        let converted = try convert(json, tempo: tempo)
        try Task.checkCancellation()
        return Review(json: json, conversion: converted)
    }
}
