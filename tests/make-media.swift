// 测试用：生成一段 MOV，和一对实况照片（JPG 和 MOV 写上同一个编号）。
//   swiftc -parse-as-library make-media.swift -o make-media && ./make-media in.jpg clip.mov live.jpg live.mov
import AVFoundation
import ImageIO

let args = CommandLine.arguments.dropFirst().map { URL(fileURLWithPath: $0) }
let source = CGImageSourceCreateWithURL(args[0] as CFURL, nil)!
let picture = CGImageSourceCreateImageAtIndex(source, 0, nil)!

func movie(_ url: URL, frames: Int, id: String?) async throws {
    let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
    let video = AVAssetWriterInput(mediaType: .video, outputSettings: [AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: 640, AVVideoHeightKey: 640])
    let pixels = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: video, sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA, kCVPixelBufferWidthKey as String: 640, kCVPixelBufferHeightKey as String: 640])
    writer.add(video)
    var marker: (AVAssetWriterInput, AVAssetWriterInputMetadataAdaptor)?
    if let id {
        let content = AVMutableMetadataItem()
        content.keySpace = .quickTimeMetadata
        content.key = "com.apple.quicktime.content.identifier" as NSString
        content.value = id as NSString
        content.dataType = "com.apple.metadata.datatype.UTF-8"
        writer.metadata = [content]
        // 封面在哪一帧
        var still: CMFormatDescription?
        CMMetadataFormatDescriptionCreateWithMetadataSpecifications(allocator: nil, metadataType: kCMMetadataFormatType_Boxed, metadataSpecifications: [[
            kCMMetadataFormatDescriptionMetadataSpecificationKey_Identifier: "mdta/com.apple.quicktime.still-image-time",
            kCMMetadataFormatDescriptionMetadataSpecificationKey_DataType: "com.apple.metadata.datatype.int8",
        ]] as CFArray, formatDescriptionOut: &still)
        let input = AVAssetWriterInput(mediaType: .metadata, outputSettings: nil, sourceFormatHint: still)
        marker = (input, AVAssetWriterInputMetadataAdaptor(assetWriterInput: input))
        writer.add(input)
    }
    precondition(writer.startWriting(), "\(String(describing: writer.error))")
    writer.startSession(atSourceTime: .zero)
    if let (input, adaptor) = marker {
        let time = AVMutableMetadataItem()
        time.keySpace = .quickTimeMetadata
        time.key = "com.apple.quicktime.still-image-time" as NSString
        time.value = 0 as NSNumber
        time.dataType = "com.apple.metadata.datatype.int8"
        adaptor.append(AVTimedMetadataGroup(items: [time], timeRange: CMTimeRange(start: CMTime(value: 3, timescale: 30), duration: CMTime(value: 1, timescale: 30))))
        input.markAsFinished()
    }
    for frame in 0..<frames {
        while !video.isReadyForMoreMediaData {
            precondition(writer.status == .writing, "\(String(describing: writer.error))")
            try await Task.sleep(nanoseconds: 2_000_000)
        }
        var buffer: CVPixelBuffer?
        CVPixelBufferPoolCreatePixelBuffer(nil, pixels.pixelBufferPool!, &buffer)
        CVPixelBufferLockBaseAddress(buffer!, [])
        let context = CGContext(data: CVPixelBufferGetBaseAddress(buffer!), width: 640, height: 640, bitsPerComponent: 8, bytesPerRow: CVPixelBufferGetBytesPerRow(buffer!),
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue)!
        context.draw(picture, in: CGRect(x: 0, y: 0, width: 640, height: 640 - frame * 4))
        // 加一块噪点，让文件大过 4 MiB，测得到分段
        if id == nil {
            let base = CVPixelBufferGetBaseAddress(buffer!)!, row = CVPixelBufferGetBytesPerRow(buffer!)
            for y in 0..<640 { arc4random_buf(base + y * row, 640 * 4) }
        }
        CVPixelBufferUnlockBaseAddress(buffer!, [])
        precondition(pixels.append(buffer!, withPresentationTime: CMTime(value: CMTimeValue(frame), timescale: 30)), "\(String(describing: writer.error))")
    }
    video.markAsFinished()
    await writer.finishWriting()
    precondition(writer.status == .completed, "\(String(describing: writer.error))")
}

@main enum Make {
    static func main() async throws {
        let id = UUID().uuidString
        try await movie(args[1], frames: 90, id: nil)
        try await movie(args[3], frames: 45, id: id)
        let target = CGImageDestinationCreateWithURL(args[2] as CFURL, "public.jpeg" as CFString, 1, nil)!
        CGImageDestinationAddImageFromSource(target, source, 0, [kCGImagePropertyMakerAppleDictionary: ["17": id]] as CFDictionary)
        precondition(CGImageDestinationFinalize(target))
    }
}
