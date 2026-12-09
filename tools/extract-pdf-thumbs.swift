// Extracts one picture per model from the Dungeon Blocks "All blocks" PDFs.
//
// Each PDF page is a single raster image of a grid of models. Under each model
// is a caption such as "010-Ground Angle". This tool:
//   1. renders each page,
//   2. finds the captions with Vision text recognition,
//   3. crops the area above each caption (the model picture),
//   4. trims the plain paper background around the model,
//   5. writes <out>/<SET>/<number>.jpg and <out>/<SET>/thumbs.json.
//
// Usage (macOS only, because it uses PDFKit and Vision):
//   swift tools/extract-pdf-thumbs.swift [--positions] <outDir> <SET>=<pdfPath> [<SET>=<pdfPath> ...]
//
// thumbs.json is a list of { number, caption, section, page, file }. When two captions
// in one PDF share a number, the second file gets the suffix "-2", and so on.
//
// With --positions, the tool also writes <out>/<SET>/positions.json, which
// tools/write-picture-positions.js turns into a stored picture positions file
// (see tools/pdf-pictures.js). It holds:
//   pages     for each page, { page, image, width, height }: the SHA-256 of the page's JPEG
//             image as stored in the PDF, or null when the page has no single JPEG image,
//             and the size in pixels of the rendered page that the positions were measured on
//   pictures  the thumbs.json records, each with
//             crop  [x, y, width, height] of the picture on the page
//             hide  the text boxes covered with paper color: { box: [x, y, width, height], sample: [x, y] },
//                   where `sample` is the point whose color fills the box
//   All positions are fractions of the page width and height, with the origin at the top left.

import AppKit
import CoreGraphics
import CryptoKit
import Foundation
import PDFKit
import Vision

struct Caption {
    let number: String
    let text: String
    let box: CGRect // pixel space, origin at top left
}

// All text that Vision found on one page.
struct PageText {
    var captions: [Caption] = []
    var otherLines: [String] = [] // text that is not a model caption, such as a section title
    var allBoxes: [CGRect] = []
}

struct ThumbRecord: Codable {
    let number: String
    let caption: String
    let section: String // the title of the most recent section divider page, or ""
    let page: Int
    let file: String
}

// A text box that hideText covers, and the point whose color it uses.
struct HiddenText: Codable {
    let box: [Double]
    let sample: [Double]
}

struct PositionRecord: Codable {
    let number: String
    let caption: String
    let section: String
    let page: Int
    let file: String
    let crop: [Double]
    let hide: [HiddenText]
}

struct PageImage: Codable {
    let page: Int
    let image: String?
    let width: Int
    let height: Int
}

struct Positions: Codable {
    let pages: [PageImage]
    let pictures: [PositionRecord]
}

let renderScale: CGFloat = 4.0
let thumbMaxSide: CGFloat = 480

func renderPage(_ page: PDFPage) -> CGImage? {
    let bounds = page.bounds(for: .mediaBox)
    let width = Int(bounds.width * renderScale)
    let height = Int(bounds.height * renderScale)
    guard let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    ) else { return nil }
    context.setFillColor(CGColor(gray: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: width, height: height))
    context.scaleBy(x: renderScale, y: renderScale)
    page.draw(with: .mediaBox, to: context)
    return context.makeImage()
}

func digitsFromLookalikes(_ value: String) -> String {
    let swaps: [Character: Character] = ["O": "0", "o": "0", "S": "5", "s": "5", "I": "1", "l": "1", "B": "8"]
    return String(value.map { swaps[$0] ?? $0 })
}

// Captions start with a three-digit model number, for example "010-Angle".
// Some also start with the set code, for example "MT1-736-Wood Level Grid 3X6".
// A few use two digits, for example "39-Water Bones 1"; those are padded to three.
func readText(in image: CGImage) throws -> PageText {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    try VNImageRequestHandler(cgImage: image).perform([request])

    let width = CGFloat(image.width)
    let height = CGFloat(image.height)
    let pattern = try NSRegularExpression(pattern: #"^\s*(?:[A-Za-z]{2,3}\d?\s*[-–.~]\s*)?(\d{2,3})\s*[-–.~]\s*(.*)$"#)
    // Script-font captions such as "ud-0S4-Prison Cell" get letters in place of digits.
    // This second pattern needs the set code in front, so ordinary words do not match.
    let lookalikePattern = try NSRegularExpression(pattern: #"^\s*[A-Za-z]{2,3}\d?\s*[-–.~]\s*([0-9OoSsIlB]{3})\s*[-–.~]\s*(.*)$"#)
    var page = PageText()
    for observation in request.results ?? [] {
        guard let text = observation.topCandidates(1).first?.string else { continue }
        // Vision boxes are normalized with the origin at the bottom left.
        let b = observation.boundingBox
        let box = CGRect(x: b.minX * width, y: (1 - b.maxY) * height, width: b.width * width, height: b.height * height)
        page.allBoxes.append(box)
        // The "Dungeon Blocks" logo sits in the top left corner of every page.
        let isLogo = box.maxY < height * 0.1 && box.minX < width * 0.4
        let range = NSRange(text.startIndex..., in: text)
        if let match = pattern.firstMatch(in: text, range: range) ?? lookalikePattern.firstMatch(in: text, range: range),
           let numberRange = Range(match.range(at: 1), in: text),
           let nameRange = Range(match.range(at: 2), in: text) {
            let number = digitsFromLookalikes(String(text[numberRange]))
            let padded = String(repeating: "0", count: 3 - number.count) + number
            page.captions.append(Caption(number: padded, text: String(text[nameRange]), box: box))
        } else if !isLogo {
            page.otherLines.append(text)
        }
    }
    return page
}

// A page with no captions is a section divider, for example "BASIC ELEMENTS".
func sectionTitle(of page: PageText) -> String? {
    guard page.captions.isEmpty else { return nil }
    var words = page.otherLines.joined(separator: " ").split(separator: " ").map(String.init)
    // The logo is larger on XL sets and is not always caught by position.
    // Drop its words ("DUNGEON", "BLOCKS", "XL", often misread) from the start of the title.
    while let first = words.first?.uppercased(), first == "DUNGEON" || first.hasPrefix("BLOCK") || first == "XL" {
        words.removeFirst()
    }
    let title = words.joined(separator: " ")
    return title.isEmpty ? nil : title
}

// Groups values that are within `tolerance` of each other and returns each group's mean.
func clusterCenters(_ values: [CGFloat], tolerance: CGFloat) -> [CGFloat] {
    var groups: [[CGFloat]] = []
    for value in values.sorted() {
        if let last = groups.last?.last, value - last <= tolerance {
            groups[groups.count - 1].append(value)
        } else {
            groups.append([value])
        }
    }
    return groups.map { $0.reduce(0, +) / CGFloat($0.count) }
}

// A coarse grid of "is this model, not paper?" flags for the whole page.
// One cell covers `maskStep` x `maskStep` pixels, which keeps the flood fill fast.
let maskStep = 4

struct ContentMask {
    let width: Int
    let height: Int
    var cells: [Bool]

    subscript(x: Int, y: Int) -> Bool { cells[y * width + x] }
}

func buildContentMask(_ image: CGImage) -> ContentMask? {
    guard let data = image.dataProvider?.data, let bytes = CFDataGetBytePtr(data) else { return nil }
    let bytesPerPixel = image.bitsPerPixel / 8
    let width = image.width / maskStep
    let height = image.height / maskStep
    var cells = [Bool](repeating: false, count: width * height)
    for cy in 0..<height {
        for cx in 0..<width {
            // Sample the middle pixel of the cell.
            let offset = (cy * maskStep + maskStep / 2) * image.bytesPerRow + (cx * maskStep + maskStep / 2) * bytesPerPixel
            let r = Int(bytes[offset]), g = Int(bytes[offset + 1]), b = Int(bytes[offset + 2])
            let brightest = max(r, g, b), darkest = min(r, g, b)
            // The paper is light and nearly grey. Everything else is model.
            let isPaper = darkest > 170 && brightest - darkest < 28
            cells[cy * width + cx] = !isPaper
        }
    }
    return ContentMask(width: width, height: height, cells: cells)
}

// Returns the band of the page between the caption row above and `caption`.
func bandRect(for caption: Caption, captions: [Caption], imageWidth: CGFloat) -> CGRect {
    let window = imageWidth * 0.25
    let rowAboveBottoms = captions
        .filter { $0.box.maxY < caption.box.minY - caption.box.height }
        .filter { abs($0.box.midX - caption.box.midX) < window || ($0.box.minX < caption.box.midX && $0.box.maxX > caption.box.midX) }
        .map { $0.box.maxY }
    // Two-line captions put a second line under the first; skip past it.
    let top = (rowAboveBottoms.max() ?? 0) + caption.box.height * 1.6
    let bottom = caption.box.minY - caption.box.height * 0.3
    return CGRect(x: 0, y: top, width: imageWidth, height: max(1, bottom - top))
}

// Removes text from the mask, so captions and section titles are not seen as models.
func clearText(_ mask: inout ContentMask, boxes: [CGRect]) {
    for box in boxes {
        let minX = max(0, Int(box.minX) / maskStep - 2), maxX = min(mask.width - 1, Int(box.maxX) / maskStep + 2)
        let minY = max(0, Int(box.minY) / maskStep - 2), maxY = min(mask.height - 1, Int(box.maxY) / maskStep + 2)
        guard minX <= maxX, minY <= maxY else { continue }
        for y in minY...maxY {
            for x in minX...maxX { mask.cells[y * mask.width + x] = false }
        }
    }
}

// A connected group of model cells, with its bounds in pixels.
struct Blob {
    let count: Int
    let rect: CGRect
}

// Finds every connected group of model cells on the page. Groups that touch
// the page border are the torn-paper edge, and small groups are specks.
func findBlobs(_ mask: ContentMask) -> [Blob] {
    var visited = [Bool](repeating: false, count: mask.width * mask.height)
    var blobs: [Blob] = []
    let border = max(2, mask.width / 40)
    let minimumCount = mask.width * mask.height / 400

    for seedY in 0..<mask.height {
        for seedX in 0..<mask.width where mask[seedX, seedY] && !visited[seedY * mask.width + seedX] {
            var stack = [(seedX, seedY)]
            visited[seedY * mask.width + seedX] = true
            var count = 0, minX = seedX, maxX = seedX, minY = seedY, maxY = seedY
            while let (x, y) = stack.popLast() {
                count += 1
                minX = min(minX, x); maxX = max(maxX, x); minY = min(minY, y); maxY = max(maxY, y)
                // Step two cells at a time so thin gaps inside one model do not split it.
                for (dx, dy) in [(1, 0), (-1, 0), (0, 1), (0, -1), (2, 0), (-2, 0), (0, 2), (0, -2)] {
                    let nx = x + dx, ny = y + dy
                    guard nx >= 0, nx < mask.width, ny >= 0, ny < mask.height else { continue }
                    let index = ny * mask.width + nx
                    if mask[nx, ny] && !visited[index] {
                        visited[index] = true
                        stack.append((nx, ny))
                    }
                }
            }
            let touchesBorder = minX < border || minY < border || maxX > mask.width - border || maxY > mask.height - border
            // Torn-edge shadows are thin lines, so they fill little of their bounding box.
            // A model that touches the border fills much more of it.
            let fill = Double(count) / Double((maxX - minX + 1) * (maxY - minY + 1))
            let isEdgeShadow = touchesBorder && fill < 0.2
            if count >= minimumCount && !isEdgeShadow {
                let pad = 3
                let rect = CGRect(
                    x: (minX - pad) * maskStep, y: (minY - pad) * maskStep,
                    width: (maxX - minX + 1 + pad * 2) * maskStep, height: (maxY - minY + 1 + pad * 2) * maskStep
                )
                blobs.append(Blob(count: count, rect: rect))
            }
        }
    }
    return blobs
}

// How far `blob` is from `caption`. A model normally sits directly above its
// caption, sometimes beside it. Blobs below the caption get a large penalty.
func distance(from caption: Caption, to blob: Blob) -> CGFloat {
    let anchor = CGPoint(x: caption.box.midX, y: caption.box.minY)
    let dx = max(blob.rect.minX - anchor.x, 0, anchor.x - blob.rect.maxX)
    let dy = max(blob.rect.minY - anchor.y, 0, anchor.y - blob.rect.maxY)
    let isBelow = blob.rect.minY > caption.box.maxY
    return (dx * dx + dy * dy).squareRoot() + (isBelow ? 100_000 : 0)
}

// Pairs each caption with one blob, closest pairs first. Captions without a
// blob are left out of the result.
func matchBlobs(captions: [Caption], blobs: [Blob]) -> [Int: Blob] {
    var pairs: [(caption: Int, blob: Int, distance: CGFloat)] = []
    for (c, caption) in captions.enumerated() {
        for (b, blob) in blobs.enumerated() {
            pairs.append((c, b, distance(from: caption, to: blob)))
        }
    }
    pairs.sort { $0.distance < $1.distance }
    var result: [Int: Blob] = [:]
    var usedBlobs = Set<Int>()
    for pair in pairs where result[pair.caption] == nil && !usedBlobs.contains(pair.blob) {
        result[pair.caption] = blobs[pair.blob]
        usedBlobs.insert(pair.blob)
    }
    return result
}

// Used when no blob is found: a column-wide cell above the caption.
func fallbackRect(for caption: Caption, band: CGRect, captions: [Caption], imageWidth: CGFloat) -> CGRect {
    let columns = clusterCenters(captions.map { $0.box.midX }, tolerance: imageWidth * 0.08)
    let center = caption.box.midX
    let index = columns.enumerated().min(by: { abs($0.element - center) < abs($1.element - center) })!.offset
    let left = index == 0 ? 0 : (columns[index - 1] + columns[index]) / 2
    let right = index == columns.count - 1 ? imageWidth : (columns[index] + columns[index + 1]) / 2
    return CGRect(x: left, y: band.minY, width: right - left, height: band.height)
}

// The text boxes that hideText covers: each box grown by 4 pixels, and the
// point just above and left of the box whose color fills it.
func hiddenText(in image: CGImage, crop: CGRect, textBoxes: [CGRect]) -> [(box: CGRect, sample: CGPoint)] {
    textBoxes.filter { $0.intersects(crop) }.map { box in
        let sampleX = min(image.width - 1, max(0, Int(box.minX) - 4))
        let sampleY = min(image.height - 1, max(0, Int(box.minY) - 4))
        return (box.insetBy(dx: -4, dy: -4), CGPoint(x: sampleX, y: sampleY))
    }
}

// Covers text inside `crop` with the paper color found just above each text box.
// This hides captions that overlap a model picture.
func hideText(in image: CGImage, crop: CGRect, textBoxes: [CGRect]) -> CGImage? {
    guard let picture = image.cropping(to: crop),
          let data = image.dataProvider?.data, let bytes = CFDataGetBytePtr(data) else { return nil }
    let context = CGContext(
        data: nil, width: picture.width, height: picture.height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )!
    context.draw(picture, in: CGRect(x: 0, y: 0, width: picture.width, height: picture.height))
    let bytesPerPixel = image.bitsPerPixel / 8
    for (box, sample) in hiddenText(in: image, crop: crop, textBoxes: textBoxes) {
        let offset = Int(sample.y) * image.bytesPerRow + Int(sample.x) * bytesPerPixel
        context.setFillColor(CGColor(
            red: CGFloat(bytes[offset]) / 255, green: CGFloat(bytes[offset + 1]) / 255,
            blue: CGFloat(bytes[offset + 2]) / 255, alpha: 1
        ))
        // CGContext puts the origin at the bottom left; the boxes use the top left.
        let local = box.offsetBy(dx: -crop.minX, dy: -crop.minY)
        context.fill(CGRect(x: local.minX, y: CGFloat(picture.height) - local.maxY, width: local.width, height: local.height))
    }
    return context.makeImage()
}

func writeJPEG(_ image: CGImage, to url: URL) throws {
    let longest = CGFloat(max(image.width, image.height))
    let scale = min(1, thumbMaxSide / longest)
    let width = Int(CGFloat(image.width) * scale)
    let height = Int(CGFloat(image.height) * scale)
    let context = CGContext(
        data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
        space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
    )!
    context.interpolationQuality = .high
    context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
    let rep = NSBitmapImageRep(cgImage: context.makeImage()!)
    guard let jpeg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.82]) else {
        throw NSError(domain: "extract", code: 1, userInfo: [NSLocalizedDescriptionKey: "JPEG encode failed"])
    }
    try jpeg.write(to: url)
}

// The SHA-256 of the page's image, when the page holds exactly one JPEG image.
// The bytes are the image stream as stored in the PDF, so tools/pdf-pictures.js
// can find the same image without rendering the page.
func pageImageHash(_ page: PDFPage) -> String? {
    guard let dictionary = page.pageRef?.dictionary else { return nil }
    var resources: CGPDFDictionaryRef?
    var xObjects: CGPDFDictionaryRef?
    guard CGPDFDictionaryGetDictionary(dictionary, "Resources", &resources), let resources,
          CGPDFDictionaryGetDictionary(resources, "XObject", &xObjects), let xObjects else { return nil }
    var hashes: [String] = []
    var others = 0
    CGPDFDictionaryApplyBlock(xObjects, { _, object, _ in
        var stream: CGPDFStreamRef?
        var format = CGPDFDataFormat.raw
        if CGPDFObjectGetValue(object, .stream, &stream), let stream,
           let data = CGPDFStreamCopyData(stream, &format), format == .jpegEncoded {
            hashes.append(SHA256.hash(data: data as Data).map { String(format: "%02x", $0) }.joined())
        } else {
            others += 1
        }
        return true
    }, nil)
    return hashes.count == 1 && others == 0 ? hashes[0] : nil
}

// A rectangle in pixels as fractions of the image size, rounded to 6 places.
func fractions(_ rect: CGRect, of image: CGImage) -> [Double] {
    let w = Double(image.width), h = Double(image.height)
    return [rect.minX / w, rect.minY / h, rect.width / w, rect.height / h].map { ($0 * 1_000_000).rounded() / 1_000_000 }
}

func fractions(_ point: CGPoint, of image: CGImage) -> [Double] {
    [Double(point.x) / Double(image.width), Double(point.y) / Double(image.height)].map { ($0 * 1_000_000).rounded() / 1_000_000 }
}

func extract(set: String, pdfPath: String, outDir: URL, writePositions: Bool) throws {
    guard let document = PDFDocument(url: URL(fileURLWithPath: pdfPath)) else {
        throw NSError(domain: "extract", code: 2, userInfo: [NSLocalizedDescriptionKey: "Cannot open \(pdfPath)"])
    }
    let setDir = outDir.appendingPathComponent(set)
    try FileManager.default.createDirectory(at: setDir, withIntermediateDirectories: true)
    var records: [ThumbRecord] = []
    var positions: [PositionRecord] = []
    var pageImages: [PageImage] = []
    var usedNames = Set<String>()
    var section = ""

    for pageIndex in 0..<document.pageCount {
        guard let page = document.page(at: pageIndex), let image = renderPage(page) else { continue }
        if writePositions { pageImages.append(PageImage(page: pageIndex + 1, image: pageImageHash(page), width: image.width, height: image.height)) }
        let text = try readText(in: image)
        // Page 1 is the cover. Its title is the set name, not a section.
        if pageIndex > 0, let title = sectionTitle(of: text) {
            section = title
            continue
        }
        let captions = text.captions
        guard var mask = buildContentMask(image) else { continue }
        clearText(&mask, boxes: text.allBoxes)
        let matches = matchBlobs(captions: captions, blobs: findBlobs(mask))
        let imageWidth = CGFloat(image.width)
        for (index, caption) in captions.enumerated() {
            let band = bandRect(for: caption, captions: captions, imageWidth: imageWidth)
            let crop = matches[index]?.rect.intersection(CGRect(x: 0, y: 0, width: image.width, height: image.height))
                ?? fallbackRect(for: caption, band: band, captions: captions, imageWidth: imageWidth)
            let pixelCrop = crop.integral
            guard let picture = hideText(in: image, crop: pixelCrop, textBoxes: text.allBoxes) else { continue }
            var name = caption.number
            var suffix = 2
            while usedNames.contains(name) {
                name = "\(caption.number)-\(suffix)"
                suffix += 1
            }
            usedNames.insert(name)
            let file = "\(name).jpg"
            try writeJPEG(picture, to: setDir.appendingPathComponent(file))
            records.append(ThumbRecord(number: caption.number, caption: caption.text, section: section, page: pageIndex + 1, file: file))
            if writePositions {
                let hide = hiddenText(in: image, crop: pixelCrop, textBoxes: text.allBoxes).map {
                    HiddenText(box: fractions($0.box, of: image), sample: fractions($0.sample, of: image))
                }
                positions.append(PositionRecord(
                    number: caption.number, caption: caption.text, section: section, page: pageIndex + 1, file: file,
                    crop: fractions(pixelCrop, of: image), hide: hide
                ))
            }
        }
    }

    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    try encoder.encode(records).write(to: setDir.appendingPathComponent("thumbs.json"))
    if writePositions {
        try encoder.encode(Positions(pages: pageImages, pictures: positions)).write(to: setDir.appendingPathComponent("positions.json"))
    }
    print("\(set): \(records.count) pictures from \(document.pageCount) pages")
}

var arguments = CommandLine.arguments.dropFirst()
let writePositions = arguments.first == "--positions"
if writePositions { arguments = arguments.dropFirst() }
guard let outPath = arguments.first, arguments.count >= 2 else {
    print("Usage: swift tools/extract-pdf-thumbs.swift [--positions] <outDir> <SET>=<pdfPath> ...")
    exit(1)
}
let outDir = URL(fileURLWithPath: outPath)
for pair in arguments.dropFirst() {
    let parts = pair.split(separator: "=", maxSplits: 1).map(String.init)
    guard parts.count == 2 else {
        print("Skipping malformed argument: \(pair)")
        continue
    }
    do {
        try extract(set: parts[0], pdfPath: parts[1], outDir: outDir, writePositions: writePositions)
    } catch {
        print("\(parts[0]): \(error.localizedDescription)")
        exit(1)
    }
}
