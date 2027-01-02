import CryptoKit
import Foundation
import WebKit

/// What has to be known while the page is closed: our server, and the key with which it writes to this phone.
struct RingStore {
  var saved = UserDefaults.standard

  /// Like a cookie: only this phone and our server have it.
  var key: String {
    if let key = saved.string(forKey: "ring key") { return key }
    let made = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0).base64EncodedString() }
    saved.set(made, forKey: "ring key")
    return made
  }

  func origin(_ side: String) -> String? { saved.string(forKey: "origin \(side)") }
  func setOrigin(_ side: String, _ origin: String) { saved.set(origin, forKey: "origin \(side)") }

  /// What the server sealed (server/fcm.js seal): 12 bytes, the text, 16 bytes.
  func open(_ sealed: String) -> [String: Any]? {
    guard let bytes = Data(base64Encoded: sealed), let secret = Data(base64Encoded: key),
      let box = try? AES.GCM.SealedBox(combined: bytes),
      let text = try? AES.GCM.open(box, using: SymmetricKey(data: secret))
    else { return nil }
    return (try? JSONSerialization.jsonObject(with: text)) as? [String: Any]
  }

  /// As the page would: signed in with its cookie.
  func post(_ side: String, _ what: String, _ body: [String: Any], done: @escaping () -> Void = {}) {
    guard let origin = origin(side), let url = URL(string: "\(origin)/api/\(what)?as=\(side)"), let host = url.host else { return done() }
    DispatchQueue.main.async {
      WKWebsiteDataStore.default().httpCookieStore.getAllCookies { all in
        let ours = all.filter { $0.domain == host }.map { "\($0.name)=\($0.value)" }
        var request = URLRequest(url: url, timeoutInterval: 8)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "content-type")
        if !ours.isEmpty { request.setValue(ours.joined(separator: "; "), forHTTPHeaderField: "cookie") }
        request.httpBody = try? JSONSerialization.data(withJSONObject: body)
        URLSession.shared.dataTask(with: request) { _, answer, error in
          let status = (answer as? HTTPURLResponse)?.statusCode ?? 0
          if status != 200 { NSLog("ring: %@ %d %@", what, status, error?.localizedDescription ?? "") }
          DispatchQueue.main.async(execute: done)
        }.resume()
      }
    }
  }
}
