// 测试用：把一张 JPG 和一段 MOV 做成一对实况照片（两边写上同一个编号）。
//   swift make-live.swift in.jpg in.mov out.jpg out.mov
import AVFoundation
import ImageIO

let args = CommandLine.arguments.dropFirst().map { URL(fileURLWithPath: $0) }
let id = UUID().uuidString

let source = CGImageSourceCreateWithURL(args[0] as CFURL, nil)!
let target = CGImageDestinationCreateWithURL(args[2] as CFURL, "public.jpeg" as CFString, 1, nil)!
CGImageDestinationAddImageFromSource(target, source, 0, [kCGImagePropertyMakerAppleDictionary: ["17": id]] as CFDictionary)
precondition(CGImageDestinationFinalize(target))

let asset = AVURLAsset(url: args[1])
let track = try await asset.loadTracks(withMediaType: .video)[0]
let format = try await track.load(.formatDescriptions)[0]
let writer = try AVAssetWriter(outputURL: args[3], fileType: .mov)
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
let marker = AVAssetWriterInput(mediaType: .metadata, outputSettings: nil, sourceFormatHint: still)
let adaptor = AVAssetWriterInputMetadataAdaptor(assetWriterInput: marker)
let video = AVAssetWriterInput(mediaType: .video, outputSettings: nil, sourceFormatHint: format)
writer.add(video)
writer.add(marker)

let reader = try AVAssetReader(asset: asset)
let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
reader.add(output)
precondition(reader.startReading() && writer.startWriting())
writer.startSession(atSourceTime: .zero)
let time = AVMutableMetadataItem()
time.keySpace = .quickTimeMetadata
time.key = "com.apple.quicktime.still-image-time" as NSString
time.value = 0 as NSNumber
time.dataType = "com.apple.metadata.datatype.int8"
adaptor.append(AVTimedMetadataGroup(items: [time], timeRange: CMTimeRange(start: CMTime(value: 1, timescale: 10), duration: CMTime(value: 1, timescale: 30))))
marker.markAsFinished()
while let sample = output.copyNextSampleBuffer() {
    guard CMSampleBufferGetNumSamples(sample) > 0 else { continue }
    while !video.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 5_000_000) }
    precondition(video.append(sample))
}
video.markAsFinished()
await writer.finishWriting()
precondition(writer.status == .completed, "\(String(describing: writer.error))")
