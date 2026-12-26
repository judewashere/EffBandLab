GATE: OPEN 4 (rounds used up)

# Studio interface review

## Current studio walkthrough

The public iPhone Home Screen workflow now includes [track and master inserts](previews/web-app-inserts.png), the [sample editor](previews/web-app-sampler.png), the [instrument](previews/web-app-keys.png) and [project backups](previews/web-app-backups.png). The saved file [opens back into the layer mixer](previews/web-app-reopened.png). For the native layout, see [iPhone layers](previews/iphone-layers.png), [iPhone sampler](previews/iphone-sampler.png) and [iPad backups](previews/ipad-backups.png). These screenshots come from separate simulator tests. The gate and findings below describe the earlier design review.

The current workflow puts **Import BandLab tracks** next to the opening actions and inside **Layers**. The guide opens the importer directly below its introduction. The selection screen starts with dry versions when it recognizes a dry and processed pair. A warning identifies unavailable tracks or selected pairs that would play twice. The primary actions stay visible while the list scrolls on short phones. The [opening screen](previews/web-app-home.png) and [download panels](previews/web-app-stems.png) put **Open source** next to **Buy me a coffee**. The GitHub icon and label share one link. The [desktop mixer](previews/web-mixer.png) shows the two demo parts with the timeline and import actions. These changes were checked separately from the earlier layout report below.

## Accepted exceptions

| Check | Location | Reason |
| --- | --- | --- |
| `moment-none` | Whole page | Scrubbing, meters and a playable vocal demo are the main interactions. An extra promotional section would displace the mixer. |
| `no-visual` | Phone workspace | The small EQ, profile and waveform drawings provide visual feedback. The checker looks for a larger illustration. |
| `row-lines` | `#studio` | The profile bank spans four rows. Its top and bottom align with the full set of controls at its right. |
| `container-edges` | `#drop .import h1` | The recording and file actions sit between the two waveforms. The short instruction is centered over those actions. |
| `container-edges` | `#workspace .container.wrap` | The main screen contains a working console. Keeping the profile bank alongside it preserves access to the tools. |

## Open checks

The final three gate runs reported 14, 11 and 4 failures. The four remaining flags apply at 1,440 CSS pixels. The [desktop screenshot](previews/web-desktop.png) shows the 292 px profile bank at the left and the 22 px gap before the controls.

| Check | Location | Finding |
| --- | --- | --- |
| `container-edges` | `#tools` | The tab strip runs from x 382 to 1,372. The workspace starts at x 68. |
| `container-edges` | `#tone` | The tone panel uses the same right column as the tabs. |
| `edge-left` | `.panel.monitor` | The preview begins at x 382. |
| `edge-left` | `.panel.tone` | The tone controls begin at x 382. |

Those panels share an edge in the second column. The two left-edge flags also appear in the separate 1,024 px layout check at x 284.3, where the workspace starts at x 26.4. No controls overran the screen in the overflow checks. The gate also warned about the small visual, the **Export master** label, the mirrored waveform and the offset controls in the compact layout.

## Design choices

EffBandLab is an audio editing application. The [first screen](previews/web-app-home.png) opens directly to **Record**, file import and the vocal demo. A compact profile selector replaces the profile bank on small screens. After loading audio, the transport keeps **Record** next to **Play**. The [microphone panel](previews/web-app-record.png) separates device discovery from starting a take. The [USB example](previews/web-device.png) uses a simulated input.

Charcoal reduces glare around the orange playhead and EQ curve. A coral button with a recording dot and a text label distinguishes recording from playback. Mint and amber help separate layer waveforms. System sans-serif labels pair with monospaced times and levels. The [mix](previews/web-vocal.png), [presets](previews/web-presets.png) and [export](previews/web-app-export.png) screens show the actual controls.

Voice uses short action verbs, units on readings and explicit explanations when an action needs microphone access. Copy lint found no failures or warnings in 164 words. It noted one list of supported audio formats.

## Checks and limits

- The separate multi-width consistency pass counted 26 failures and 13 warnings across 1,440, 1,024, 820, 768 and 390 px, before the final gate. These include repeated panel alignment, small chart and illustration checks. The last two-width quick pass counted six failures and six warnings before exceptions. The intermediate checks at 1,280, 1,152 and 896 px and the 320 px horizontal overflow walk were clear.
- The layout check found no issues at 820 × 1,180, 768 × 1,024, 390 × 844 and 320 × 740. Review included screenshots of recording setup, active playback, layers, presets and export.
- Performance checks on the tested layout found no failures, warnings or broken requests. Initial transfers were 322.4 KiB on desktop and 288.3 KiB on the phone layout. Layout shift was 0.000 on both. Those readings exclude subsequent codec loads, the full offline cache and the optional codec source archive.
- The checker listed no assumed facts. The project already used the name EffBandLab. The [public studio](https://effbandlab.lol) is the published address. No contact form, external form destination, new brand, stand-in photography, client artwork or media replacement is pending.
- Safari checks used an iOS simulator. Physical touch, real microphone hardware and interface latency still need a device trial. See the [functional checks](VERIFICATION.md) for the devices and signals used.
