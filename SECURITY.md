# Reporting a vulnerability

Use the repository’s **Security → Report a vulnerability** option when available. [GitHub’s reporting guide](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability) describes the private report flow. If the option is unavailable, ask the maintainer for a private contact in an issue. Keep the details private until there is a safe way to share them.

Include the release or commit, operating system, browser or app, a short reproduction using generated or public-domain audio, the observed outcome and the anticipated impact. Redact file paths, microphone IDs, login details and private preset links.

## Privacy boundaries

- The application processes imported audio and recorded takes on the device. Closing a project or refreshing the web page can lose unsaved edits.
- Microphone setup stays passive. **Find microphones** may request access and briefly activate an input for discovery. **Start recording** initiates a take.
- Reviewing a public BandLab preset link contacts BandLab with the shared identifier. A pasted JSON preset can be converted locally.
- Serve only the packaged web files from a dedicated HTTPS origin. Keep project files, credentials, logs and recordings out of the web root.
