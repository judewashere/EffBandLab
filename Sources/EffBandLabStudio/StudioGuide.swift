import SwiftUI
import ImageIO

/// The guide and license notices work offline. Only the two support
/// links open an external site.
struct StudioSupport: View {
    static let repository = URL(string: "https://github.com/judewashere/EffBandLab")!
    static let coffee = URL(string: "https://buymeacoffee.com/judealxnder")!
    static let mark: CGImage? = {
        guard let resource = CompressedWriter.resources.url(forResource: "GitHub_Invertocat_White",
                                                            withExtension: "png", subdirectory: "Codecs"),
              let source = CGImageSourceCreateWithURL(resource as CFURL, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }()
    var topic: GuideTopic?

    var body: some View {
        ViewThatFits(in: .horizontal) {
            links(wide: true).fixedSize(horizontal: true, vertical: false)
            links(wide: false)
        }
        .buttonStyle(.plain)
        .foregroundStyle(Ink.text)
        .frame(maxWidth: .infinity)
    }

    private func links(wide: Bool) -> some View {
        HStack(spacing: wide ? 26 : 9) {
            GuideButton(topic: topic, compact: !wide)
            Link(destination: Self.repository) {
                HStack(spacing: 5) {
                    if let mark = Self.mark {
                        Image(decorative: mark, scale: 1).resizable().scaledToFit().frame(width: wide ? 18 : 16)
                    }
                    Text("Open source").lineLimit(1).minimumScaleFactor(0.78)
                }.frame(minHeight: 34).contentShape(Rectangle())
            }
            .accessibilityIdentifier("studio.source")
            .accessibilityLabel("Open source on GitHub")
            .help("View EffBandLab on GitHub")
            Link(destination: Self.coffee) {
                HStack(spacing: 4) {
                    if wide { Image(systemName: "cup.and.saucer.fill").foregroundStyle(Ink.fire) }
                    Text("Buy me a coffee").lineLimit(1).minimumScaleFactor(0.78)
                    Image(systemName: "arrow.up.right").font(.caption2.weight(.bold)).foregroundStyle(Ink.sub)
                }.frame(minHeight: 34).contentShape(Rectangle())
            }.accessibilityIdentifier("studio.coffee")
        }
        .font(.system(size: wide ? 13 : 12, weight: .semibold))
        #if os(iOS)
        .frame(minHeight: 44)
        #endif
    }
}

struct GuideButton: View {
    var topic: GuideTopic?
    var compact = true
    var iconOnly = false
    var beforeOpening: (() -> Void)?
    @State private var presenting = false

    var body: some View {
        Button { beforeOpening?(); presenting = true } label: {
            HStack(spacing: 5) {
                Image(systemName: iconOnly ? "questionmark.circle" : "book")
                    .font(iconOnly ? .title3 : .body).foregroundStyle(Ink.cool)
                if !iconOnly { Text(compact ? "Guide" : "Studio guide").lineLimit(1).minimumScaleFactor(0.78) }
            }.frame(minWidth: iconOnly ? 40 : nil, minHeight: iconOnly ? 42 : 34).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("guide.open")
        .tooltip(topic.map { "Guide to " + $0.title } ?? "Studio guide")
        .sheet(isPresented: $presenting) { StudioGuide(topic: topic) }
    }
}

struct StudioGuide: View {
    @State private var selected: GuideTopic?
    @State private var search = ""
    @State private var notices = false
    @Environment(\.dismiss) private var dismiss
    init(topic: GuideTopic? = nil) { _selected = State(initialValue: topic) }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 10) {
                if selected != nil {
                    Button { selected = nil } label: {
                        Label("All topics", systemImage: "chevron.left").font(.headline)
                            .foregroundStyle(Ink.cool).frame(minHeight: 42).contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityIdentifier("guide.all")
                } else {
                    Label("Studio guide", systemImage: "book").font(.title2.bold())
                }
                Spacer()
                Button { notices = true } label: {
                    Image(systemName: "info.circle").font(.title3).frame(width: 42, height: 42)
                }.buttonStyle(.plain).tooltip("Credits and licenses")
                    .accessibilityIdentifier("guide.licenses")
                Button("Done") { dismiss() }.buttonStyle(ActionButton(compact: true))
                    .keyboardShortcut(.cancelAction).accessibilityIdentifier("guide.done")
            }.padding(.horizontal, 18).padding(.vertical, 11)
            Rule()
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if let selected { article(selected) }
                    else { index }
                }.frame(maxWidth: 620, alignment: .leading).padding(18)
                    .frame(maxWidth: .infinity)
            }.id(selected?.id).scrollDismissesKeyboard(.interactively)
        }
        #if os(macOS)
        .frame(width: 628, height: 570)
        #endif
        .background(Ink.background.ignoresSafeArea())
        // The compact support row constrains its labels to one line. A
        // presented SwiftUI sheet inherits that environment on iPhone.
        .lineLimit(nil).minimumScaleFactor(1)
        .foregroundStyle(Ink.text).tint(Ink.fire).preferredColorScheme(.dark)
        .sheet(isPresented: $notices) { CodecLicenses() }
    }

    private var index: some View {
        VStack(alignment: .leading, spacing: 15) {
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(Ink.sub)
                TextField("Find a tool or a task", text: $search).textFieldStyle(.plain)
                    .accessibilityIdentifier("guide.search")
                if !search.isEmpty {
                    Button { search = "" } label: { Image(systemName: "xmark.circle.fill").frame(minWidth: 32) }
                        .buttonStyle(.plain).accessibilityLabel("Clear search")
                }
            }.padding(.horizontal, 14).frame(minHeight: 46).panel()
            let rows = GuideTopic.matching(search)
            if rows.isEmpty {
                Text("Try a different word, such as “tempo”, “stems” or “mic”.").foregroundStyle(Ink.sub)
            }
            ForEach(rows) { topic in
                if topic.section != (rows.prefix(while: { $0 != topic }).last?.section ?? "") {
                    Text(topic.section).eyebrow().padding(.top, 4)
                }
                topicLink(topic)
            }
        }
    }

    private func topicLink(_ topic: GuideTopic) -> some View {
        Button { selected = topic } label: {
            HStack(spacing: 12) {
                Image(systemName: topic.icon).foregroundStyle(Ink.fire).font(.title3).frame(width: 26)
                VStack(alignment: .leading, spacing: 4) {
                    Text(topic.title).font(.headline)
                    Text(topic.summary).font(.subheadline).foregroundStyle(Ink.sub)
                }.fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 2)
                Image(systemName: "chevron.right").foregroundStyle(Ink.faint).font(.caption.bold())
            }.padding(14).frame(maxWidth: .infinity, alignment: .leading).panel().contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityIdentifier("guide.topic." + topic.id)
    }

    @ViewBuilder private func article(_ topic: GuideTopic) -> some View {
        Image(systemName: topic.icon).foregroundStyle(Ink.fire).font(.title)
        Text(topic.title).font(.title.bold()).accessibilityAddTraits(.isHeader)
        Text(topic.summary).font(.headline).foregroundStyle(Ink.cool)
        Rule()
        ForEach(Array(topic.steps.enumerated()), id: \.element.title) { index, step in
            VStack(alignment: .leading, spacing: 6) {
                Text(step.title).font(.headline).accessibilityAddTraits(.isHeader)
                Text(step.body).font(.body).lineSpacing(3).textSelection(.enabled).foregroundStyle(Ink.text.opacity(0.91))
                    .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("guide.step.\(index)")
            }.fixedSize(horizontal: false, vertical: true)
        }
        if let next = topic.next {
            Text("Related guide").eyebrow().padding(.top, 6)
            topicLink(next)
        }
    }
}
