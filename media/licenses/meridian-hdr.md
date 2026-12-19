# Meridian, UHD 4K 59.94 HDR P3/PQ (meridian-hdr)

- File: https://download.opencontent.netflix.com/Meridian/Meridian_UHD4k5994_HDR_P3PQ.mp4 (official public bucket: https://s3.amazonaws.com/download.opencontent.netflix.com/Meridian/Meridian_UHD4k5994_HDR_P3PQ.mp4)
- LICENCE CONFLICT (treated as the stricter one):
  - https://opencontent.netflix.com/ states: "Our open source content is available under the Creative Commons Attribution 4.0 International Public License", and `Meridian/creative-commons-attribution-4-intl-public-license.txt` is CC BY 4.0.
  - BUT `TechblogAssets/Meridian/meridian_license.txt` (https://s3.amazonaws.com/download.opencontent.netflix.com/TechblogAssets/Meridian/meridian_license.txt) says verbatim:
    > "High Dynamic Range (HDR) Digital Video Sequence "Meridian" Copyright (C) NETFLIX INC. 2016. This license covers an IMP master, Video Display Master (VDM), Dolby Atmos mix and sample encodes. ... This video sequence is licensed under the Creative Commons Attribution-NonCommercial-NoDerivatives 4.0 International License. ... http://creativecommons.org/licenses/by-nc-nd/4.0/"
  - Treated as **CC-BY-NC-ND-4.0**: `shipUnmodifiedOnly: true`. Never trim, never re-encode; ship the whole file or not at all.
- NC risk: the GGXR app is free, but Kenzo's channel is monetised and "non-commercial" is ambiguous. Recommend NOT shipping in the public build unless Kenzo accepts this.
- Attribution if shipped: `Meridian (c) Netflix Inc. 2016, CC BY-NC-ND 4.0, opencontent.netflix.com`
- TECHNICAL CAVEAT: **H.264 High 8-bit yuv420p, untagged** PQ/P3 (no HDR10 metadata), 3840x2160 59.94p, 718.9 s. Because it cannot be re-encoded or re-tagged, players will treat it as SDR. Low value for the public build.
- Integrity: S3 multipart ETag recomputed locally (8 MiB parts) = 959e3cc54e2b941ca7de8c0d8b95236b-102, matches server.
