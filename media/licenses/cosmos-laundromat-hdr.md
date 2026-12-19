# Cosmos Laundromat, HDR P3/PQ 2K grade (cosmos-laundromat-hdr)

- File: https://download.opencontent.netflix.com/CosmosLaundromat/CosmosLaundromat_2k24p_HDR_P3PQ.mp4 (fetched via the official public bucket https://s3.amazonaws.com/download.opencontent.netflix.com/CosmosLaundromat/CosmosLaundromat_2k24p_HDR_P3PQ.mp4)
- Licence: **Creative Commons Attribution 4.0 International** (CC-BY-4.0), https://creativecommons.org/licenses/by/4.0/
- Licence source (read 2026-11-17): https://opencontent.netflix.com/
  > "Our open source content is available under the Creative Commons Attribution 4.0 International Public License."
  The title folder ships `CosmosLaundromat/creative-commons-attribution-4-intl-public-license.txt` (CC BY 4.0, 105,020 B). The README's per-title `cosmos_laundromat_license.txt` does not exist in the bucket (404), so there is no NC/ND override for this title.
  > "Cosmos Laundromat is an Open Movie project created by Blender Studio and directed by Mathieu Auvray ... partnered with Blender Foundation and Fotokem's Keep Me Posted to re-grade Cosmos Laundromat ... in Dolby Vision HDR."
- The underlying film is CC-BY 3.0 from Blender: https://gooseberry.blender.org/about/ ("(CC) Blender Foundation | gooseberry.blender.org").
- Attribution to ship: `Cosmos Laundromat (c) Blender Foundation | gooseberry.blender.org (CC BY). HDR grade by Netflix / Fotokem Keep Me Posted, CC BY 4.0, opencontent.netflix.com`
- Modifications: allowed. `shipUnmodifiedOnly: false`.
- TECHNICAL CAVEAT: the file is **H.264 High 8-bit yuv420p, untagged** (no color_primaries/trc, no mastering-display or MaxCLL). It is a PQ/P3 signal in an 8-bit container, not HDR10 as delivered. To use it as HDR the pipeline must re-tag on re-encode (bt2020/smpte2084 plus P3 to 2020 handling); the 8-bit source limits banding quality.
- Integrity: S3 multipart ETag recomputed locally (8 MiB parts) = 0ecf875fd2c1cc92eab29282a99376e8-87, matches server.
