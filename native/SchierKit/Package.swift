// swift-tools-version: 6.2
import PackageDescription

// Everything about the app that is not its screens: the document, its
// Markdown, the editing rules, local storage, and talking to the site. It
// builds for the Mac as well as the phone, so `swift test` runs it here
// without a simulator.
let package = Package(
    name: "SchierKit",
    platforms: [.iOS(.v26), .macOS(.v15), .macCatalyst(.v26)],
    products: [.library(name: "SchierKit", targets: ["SchierKit"])],
    targets: [
        .target(name: "SchierKit", resources: [.copy("Resources/page.js")]),
        .testTarget(name: "SchierKitTests", dependencies: ["SchierKit"], exclude: ["Fixtures"]),
    ]
)
