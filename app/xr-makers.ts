// SPDX-License-Identifier: GPL-3.0-only
// Known XR-glasses makers, matched on EDID maker/product code and (case-insensitively) on the model name.
// Only 'VIT' is verified against real hardware (VITURE, registry id VIT0120). Everything else is a best guess
// from public information and marked "unverified"; model-name matching is the main safety net.

export interface XrMaker {
  name: string;
  /** 3-letter PNP manufacturer codes. */
  makerCodes: string[];
  /** Full product codes, e.g. 'VIT0120'. */
  productCodes: string[];
  /** Case-insensitive substrings of the monitor name. */
  modelSubstrings: string[];
  /** Case-insensitive whole-word matches (for short generic words that would otherwise over-match). */
  modelWords: string[];
}

export const XR_MAKERS: readonly XrMaker[] = [
  { name: 'VITURE', makerCodes: ['VIT'], productCodes: ['VIT0120'], modelSubstrings: ['viture'], modelWords: [] }, // VIT verified (VIT0120)
  { name: 'XREAL', makerCodes: ['XRE', 'NRE'], /* unverified */ productCodes: ['AUSAA49'], /* ASUS ROG XREAL R1, verified in this PC's registry */ modelSubstrings: ['xreal', 'nreal'], modelWords: ['air', 'one pro'] },
  { name: 'RayNeo', makerCodes: ['RYN'], /* unverified */ productCodes: ['TCL03D4'] /* TCL "SmartGlasses" seen in this PC's registry; RayNeo is TCL's brand, unverified */, modelSubstrings: ['rayneo'], modelWords: [] },
  { name: 'INMO', makerCodes: ['INM'], /* unverified */ productCodes: [], modelSubstrings: ['inmo'], modelWords: [] },
  { name: 'INAIR', makerCodes: [], productCodes: [], modelSubstrings: ['inair'], modelWords: [] },
  { name: 'Rokid', makerCodes: ['ROK'], /* unverified */ productCodes: [], modelSubstrings: ['rokid', 'rokid max'], modelWords: [] },
];

export interface XrMatchInput {
  makerCode?: string;
  productCode?: string;
  model?: string;
}

/** Returns the matching maker entry, or undefined. */
export function matchXrMaker(id: XrMatchInput): XrMaker | undefined {
  const code = id.makerCode?.toUpperCase();
  const prod = id.productCode?.toUpperCase();
  const model = id.model?.toLowerCase().trim() ?? '';
  const words = model.split(/[^a-z0-9]+/).filter(Boolean);
  const modelText = ` ${words.join(' ')} `;
  return XR_MAKERS.find((m) =>
    (!!code && m.makerCodes.includes(code)) ||
    (!!prod && m.productCodes.includes(prod)) ||
    (model !== '' && m.modelSubstrings.some((s) => model.includes(s))) ||
    (model !== '' && m.modelWords.some((w) => modelText.includes(` ${w} `))));
}

export function isKnownXrGlasses(id: XrMatchInput): boolean {
  return matchXrMaker(id) !== undefined;
}
