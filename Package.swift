// swift-tools-version: 6.0
import PackageDescription

let cxx: [CXXSetting] = [
    .headerSearchPath("../EffBandLabCore/src"),
    .unsafeFlags(["-Wall", "-Wextra", "-Wno-unused-parameter"]),
]

let package = Package(
    name: "EffBandLab",
    platforms: [.macOS(.v14), .iOS(.v17)],
    products: [
        .executable(name: "effbandlab", targets: ["effbandlab-cli"]),
        .executable(name: "EffBandLabApp", targets: ["EffBandLabApp"]),
    ],
    targets: [
        .target(name: "EffBandLabCore", cxxSettings: [.unsafeFlags(["-Wall", "-Wextra", "-Wno-unused-parameter"])]),
        .target(name: "EffBandLabStudio", dependencies: ["EffBandLabCore"],
                resources: [.copy("Resources/Codecs"), .copy("../../Web/demo")]),
        .executableTarget(name: "EffBandLabApp", dependencies: ["EffBandLabStudio"]),
        .executableTarget(name: "effbandlab-cli", dependencies: ["EffBandLabCore"], cxxSettings: cxx),
        .executableTarget(name: "effbandlab-lab", dependencies: ["EffBandLabCore"], cxxSettings: cxx),
        .executableTarget(name: "effbandlab-tests", dependencies: ["EffBandLabCore"], cxxSettings: cxx),
        .testTarget(name: "EffBandLabStudioTests", dependencies: ["EffBandLabStudio","EffBandLabCore"]),
    ],
    cxxLanguageStandard: .cxx20
)
