// The one source of the type scale, colours and radii. The overlay injects `tokenCss` into its shadow root and the
// build writes it to dist/tokens.css for the popup, so both surfaces resolve the same custom properties.

// Four type steps and nothing else. Each pairs a size with its line-height and tracking: `--ew-md` is the size,
// `--ew-md-lh` and `--ew-md-ls` travel with it. CSS sets all three through `type('md')`.
export const typeScale = {
  mark: { size: '15px', lineHeight: '1', tracking: '-0.02em' }, // Syncopate wordmark and pill mark
  lg: { size: '18px', lineHeight: '1.2', tracking: '-0.02em' }, // gallery domain rows, popup product heading
  md: { size: '14px', lineHeight: '1.4', tracking: '-0.005em' }, // labels, notes, primary actions, inputs
  sm: { size: '12px', lineHeight: '1.4', tracking: '0' }, // captions, metadata, hints, secondary actions
} as const;
export type TypeStep = keyof typeof typeScale;

export const colors = {
  red: '#db0907', // the accent on light surfaces
  'red-dark': '#ff453a', // only the ready `e` inside the dark smoked pill
  ink: '#0a0a0a',
  'ink-soft': 'rgba(10,10,10,.68)',
  'ink-muted': 'rgba(10,10,10,.52)',
  rule: 'rgba(0,0,0,.09)',
  paper: '#f2f2ef', // the popup's warm daylight ground
  'switch-off': '#d4d4d0',
} as const;

export const radii = { modal: '18px', panel: '40px 40px 14px 14px', pill: '999px' } as const;

export const fonts = {
  sans: `'Elsewear Inter Tight','Inter Tight',system-ui,-apple-system,'Segoe UI',sans-serif`,
  display: `'Elsewear Syncopate','Syncopate','Elsewear Inter Tight','Inter Tight',system-ui,sans-serif`,
} as const;

/** The custom property declarations, without a selector. */
export const tokenDeclarations = [
  ...Object.entries(typeScale).flatMap(([step, value]) => [`--ew-${step}:${value.size}`, `--ew-${step}-lh:${value.lineHeight}`, `--ew-${step}-ls:${value.tracking}`]),
  ...Object.entries(colors).map(([name, value]) => `--ew-${name}:${value}`),
  ...Object.entries(radii).map(([name, value]) => `--ew-radius-${name}:${value}`),
  `--ew-sans:${fonts.sans}`, `--ew-display:${fonts.display}`,
].join(';');

/** CSS for one type step: size, line-height and tracking together. */
export const type = (step: TypeStep) => `font-size:var(--ew-${step});line-height:var(--ew-${step}-lh);letter-spacing:var(--ew-${step}-ls);`;

/** The stylesheet the popup links before popup.css. */
export const tokenCss = `:root{${tokenDeclarations}}\n`;
