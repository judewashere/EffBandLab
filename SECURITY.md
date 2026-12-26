# Reporting a vulnerability

Use the repository’s **Security → Report a vulnerability** option when available. [GitHub’s reporting guide](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) describes the private report flow. If the option is unavailable, ask the maintainer for a private contact in an issue. Keep the details private until there is a safe way to share them.

Include the release or commit, operating system, browser or app, a short reproduction using generated or public-domain audio, the observed outcome and the anticipated impact. Redact file paths, microphone IDs, login details and private preset links.

## Privacy boundaries

- The application processes imported audio and recorded takes on the device. Closing a project or refreshing the web page can lose unsaved edits.
- [Project backups](docs/PROJECTS.md) contain unencrypted audio, including muted layers, material hidden by trims and any reference track. Keep them out of issue reports. Use generated test audio when reproducing a problem.
- Web autosave is opt-in for the current session and uses IndexedDB. Local storage can disappear. A portable file saved independently is the recovery option when site data or the device is lost.
- Microphone setup stays passive. **Find microphones** may request access and briefly activate an input for discovery. **Start recording** initiates a take.
- A stems ZIP can include private tracks and identifying filenames. The import screen reads local entries and processes selected audio on the device. Exporting **All** includes muted takes. Check the selection before sharing.
- The repository and support links open external sites. Neither site receives audio from the studio.
- Reviewing a public BandLab preset link contacts BandLab with the shared identifier. A pasted JSON preset can be converted locally.
- Serve only the packaged web files from a dedicated HTTPS origin. Keep project files, credentials, logs and recordings out of the web root.
