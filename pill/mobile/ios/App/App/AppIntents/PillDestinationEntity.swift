// Where a Shortcut sends its words: the Assistant or one of the open projects the app last synced (`share.targets`),
// offered in the Shortcuts editor and to Siri by name.

import AppIntents
import PillCore

struct PillDestinationEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Destination"
    static var defaultQuery = PillDestinationQuery()

    /// `assistant`, or a project's id.
    let id: String
    let name: String

    static let assistantId = "assistant"

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)")
    }

    var destination: ShareDestination {
        id == Self.assistantId ? .assistant : .project(id: id, name: name)
    }

    /// Every destination, the Assistant first, as synced; the Assistant alone before the app has synced any.
    static func all() -> [PillDestinationEntity] {
        let targets = ShareTargets.load(from: AppGroupKeychain.shared)
        let assistant = PillDestinationEntity(id: assistantId, name: Say.assistant(targets?.assistantName ?? ShareTargets.defaultAssistantName))
        let projects = (targets?.projects ?? [])
            .filter { $0.id != assistantId }
            .map { PillDestinationEntity(id: $0.id, name: $0.name) }
        return [assistant] + projects
    }
}

struct PillDestinationQuery: EntityStringQuery {
    func entities(for identifiers: [PillDestinationEntity.ID]) async throws -> [PillDestinationEntity] {
        let all = PillDestinationEntity.all()
        return identifiers.compactMap { id in all.first { $0.id == id } }
    }

    func entities(matching string: String) async throws -> [PillDestinationEntity] {
        let query = string.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let all = PillDestinationEntity.all()
        guard !query.isEmpty else { return all }
        return all.filter { $0.name.lowercased().contains(query) }
    }

    func suggestedEntities() async throws -> [PillDestinationEntity] {
        PillDestinationEntity.all()
    }
}
