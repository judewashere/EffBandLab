import SwiftUI

struct StemOptions: View {
    let project: Arrangement
    @Binding var request: StemRequest
    private var includesHidden: Bool {
        project.layers.contains { request.selected.contains($0.id) && !project.audible($0) }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            Picker("Stem processing", selection: $request.mode) {
                ForEach(StemRequest.Mode.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.segmented).labelsHidden().accessibilityIdentifier("stems.mode")
            Text(detail)
                .font(.callout).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
            Rule()
            HStack(spacing: 15) {
                Text("Layers").font(.headline)
                Spacer(minLength: 0)
                Button("Audible") { request = StemRequest(project, mode: request.mode) }
                    .accessibilityIdentifier("stems.audible")
                Button("All") { request.selected = Set(project.layers.map(\.id)) }
                    .accessibilityIdentifier("stems.all")
                Button("None") { request.selected = [] }
                    .accessibilityIdentifier("stems.none")
            }.font(.subheadline.bold()).buttonStyle(.plain).foregroundStyle(Ink.mint)
            #if os(macOS)
            ScrollView { rows }.scrollBounceBehavior(.basedOnSize)
                .frame(height: CGFloat(min(4, max(1, project.layers.count))) * 46)
            #else
            rows
            #endif
            if includesHidden {
                Label("The ZIP includes muted layers or layers outside your solo.", systemImage: "exclamationmark.triangle")
                    .font(.caption).foregroundStyle(Ink.fire).fixedSize(horizontal: false, vertical: true)
            }
            Rule()
            Text("\(request.fileCount) WAV \(request.fileCount == 1 ? "file" : "files") · \(Display.rate(project.rate)) · \(request.size(frames: project.frames))")
                .font(.subheadline.bold()).foregroundStyle(Ink.mint)
            Text("Each stereo 32-bit float file starts at zero and ends at the project end. Master processing, the reference and the click are excluded.")
                .font(.caption).foregroundStyle(Ink.sub).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var detail: String {
        switch request.mode {
        case .dry: "Keep trims and timing. Leave out inserts, level and balance."
        case .processed: "Apply each track’s enabled inserts, level and balance. Selected layers export even if muted."
        case .both: "Save each selected track twice. Dry keeps edits and timing. Processed adds inserts, level and balance."
        }
    }

    private var rows: some View {
        VStack(spacing: 2) {
            ForEach(Array(project.layers.enumerated()), id: \.element.id) { index, layer in
                let included = request.selected.contains(layer.id)
                Button {
                    if included { request.selected.remove(layer.id) }
                    else { request.selected.insert(layer.id) }
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: included ? "checkmark.circle.fill" : "circle")
                            .font(.title3).foregroundStyle(included ? Ink.mint : Ink.sub)
                        Text("\(index + 1). \(layer.title)").lineLimit(1).truncationMode(.middle)
                        Spacer(minLength: 1)
                        if !project.audible(layer) {
                            Text(layer.muted ? "Muted" : "Outside solo").font(.caption).foregroundStyle(Ink.fire)
                        } else if layer.solo {
                            Text("Solo").font(.caption).foregroundStyle(Ink.mint)
                        }
                    }.padding(.horizontal, 12).frame(minHeight: 44)
                        .background(included ? Ink.raised : Ink.well, in: RoundedRectangle(cornerRadius: 9))
                        .contentShape(Rectangle())
                }.buttonStyle(.plain)
                    .accessibilityIdentifier("stems.layer.\(index)")
                    .accessibilityAddTraits(included ? .isSelected : [])
            }
        }
    }
}
