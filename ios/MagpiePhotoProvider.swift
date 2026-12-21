import Foundation

// Magpie Link v1. A PhotoKit adapter owns every identifier and all system prompts.
// Only expose single-resource originals in v1. Live Photos require a multipart protocol.
struct PhonePhoto: Codable, Sendable {
    let id: String       // Opaque local identifier plus modification version
    let name: String
    let album: String
    let size: Int64
}

struct TrashItem: Codable, Sendable {
    let id: String
    let sha256: String?  // Present for moves. Recheck before requesting deletion.
}

enum PhotoAccess: Sendable { case denied, limited, full }

protocol MagpiePhotoProvider: Sendable {
    var changes: AsyncStream<Void> { get }
    func requestAccess() async throws -> PhotoAccess
    func snapshot() async throws -> [PhonePhoto]
    func jpeg(id: String, longestEdge: Int) async throws -> Data
    func original(id: String) async throws -> Data
    // Throw on any stale id, unsupported asset, or digest mismatch.
    // Return true only after successful PHPhotoLibrary.performChanges.
    func confirmTrash(_ items: [TrashItem]) async throws -> Bool
}
