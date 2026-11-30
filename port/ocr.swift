// Read text from images with macOS Vision, for port/legible.py.
//
//   swift port/ocr.swift jobs.json     # [{"png": path, "lang": "ja-JP"}, ...] -> JSON list of strings
//
// Each image is read with VNRecognizeTextRequest at the accurate level, in the one language
// given, with language correction off so a misdrawn glyph is not corrected into a word.
import Foundation
import Vision

struct Job: Decodable { let png: String; let lang: String }

let jobs = try JSONDecoder().decode([Job].self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))
var out: [String] = []
for job in jobs {
    let req = VNRecognizeTextRequest()
    req.recognitionLevel = .accurate
    req.revision = VNRecognizeTextRequestRevision3
    req.recognitionLanguages = [job.lang]
    req.usesLanguageCorrection = false
    let handler = VNImageRequestHandler(url: URL(fileURLWithPath: job.png))
    try handler.perform([req])
    let lines = (req.results ?? []).compactMap { $0.topCandidates(1).first?.string }
    out.append(lines.joined(separator: " "))
}
print(String(data: try JSONEncoder().encode(out), encoding: .utf8)!)
