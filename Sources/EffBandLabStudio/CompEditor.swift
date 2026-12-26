import SwiftUI

struct CompEditor: View {
    @Bindable var session: Recording

    var body: some View {
        let takes = session.takes
        let index = takes.firstIndex { $0.id == session.selectedTake } ?? 0
        let inputs = takes.map { TimelineInput(title: $0.name, audio: $0.track.audio, startTime: $0.offset) }
        TimelineWorkspace(inputs: inputs, rate: session.rate, selected: index, position: nil,
                          comp: true, allowAdd: true, tempo: $session.tempo) { bounce, _ in
            try await session.addComp(bounce.audio, offset: bounce.offset)
        }
    }
}
