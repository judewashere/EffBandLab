import SwiftUI
#if SWIFT_PACKAGE
import EffBandLabStudio
#endif

@main
struct EffBandLabApp: App {
    var body: some Scene {
        #if os(macOS)
        Window("EffBandLab", id: "studio") {
            StudioView()
                .frame(minWidth: 880, minHeight: 620)
        }
        .defaultSize(width: 1180, height: 804)
        .windowStyle(.hiddenTitleBar)
        #else
        WindowGroup { StudioView() }
        #endif
    }
}
