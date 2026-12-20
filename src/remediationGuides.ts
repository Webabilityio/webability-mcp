export interface RemediationGuide {
  slug: string
  uri: string
  name: string
  description: string
  mimeType: string
  body: string
}

export const REMEDIATION_GUIDES: RemediationGuide[] = [
  {
    slug: 'buttons',
    uri: 'webability://guides/buttons',
    name: 'Accessible Buttons',
    description: 'WCAG 4.1.2 / 2.1.1 guidance for native buttons, icon-only controls, and toggle state.',
    mimeType: 'text/markdown',
    body: `# Accessible Buttons\n\n- Use native \`<button type="button">\` instead of clickable \`<div>\` or \`<span>\`.\n- Icon-only buttons require a concise \`aria-label\` or visually hidden text.\n- Mark decorative SVGs inside buttons with \`aria-hidden="true"\`.\n- Expose toggle state with \`aria-pressed\` and disclosure state with \`aria-expanded\`.\n`,
  },
  {
    slug: 'links',
    uri: 'webability://guides/links',
    name: 'Accessible Links',
    description: 'WCAG 2.4.4 / 1.4.1 guidance for descriptive link text and image links.',
    mimeType: 'text/markdown',
    body: `# Accessible Links\n\n- Prefer specific link text over "click here" or "read more".\n- Use \`<a href="...">\` for navigation, \`<button>\` for actions.\n- When a link contains only an image, put the destination in the image \`alt\` (or \`aria-label\` on \`<a>\` and \`alt=""\` on \`<img>\`).\n- Never indicate links by color alone when embedded in prose.\n`,
  },
  {
    slug: 'images',
    uri: 'webability://guides/images',
    name: 'Images & SVG',
    description: 'WCAG 1.1.1 rules for meaningful alt text, decorative images, and inline SVGs.',
    mimeType: 'text/markdown',
    body: `# Images & SVG\n\n- Meaningful \`<img>\`: describe function or content briefly in \`alt\`, without "image of".\n- Decorative \`<img>\`: set \`alt=""\` explicitly so screen readers skip it.\n- Meaningful inline \`<svg>\`: add \`role="img"\` and a first-child \`<title>\`.\n- Avoid rendering critical text only inside raster images.\n`,
  },
  {
    slug: 'forms',
    uri: 'webability://guides/forms',
    name: 'Accessible Forms',
    description: 'WCAG 1.3.1 / 3.3.1 / 3.3.2 patterns for labels, errors, and autocomplete.',
    mimeType: 'text/markdown',
    body: `# Accessible Forms\n\n- Pair every input with a visible \`<label htmlFor="...">\`. Placeholders are not labels.\n- Group related radios/checkboxes inside \`<fieldset>\` with a \`<legend>\`.\n- Link inline validation errors via \`aria-describedby\` and set \`aria-invalid="true"\`.\n- Add standard \`autocomplete\` tokens for personal data fields (name, email, address).\n`,
  },
  {
    slug: 'modals',
    uri: 'webability://guides/modals',
    name: 'Dialogs & Modals',
    description: 'WCAG 2.1.2 / 2.4.3 guidance for focus trapping, Escape close, and focus return.',
    mimeType: 'text/markdown',
    body: `# Dialogs & Modals\n\n- Prefer native \`<dialog>\` with \`showModal()\` when possible.\n- Otherwise set \`role="dialog"\`, \`aria-modal="true"\`, and \`aria-labelledby\`.\n- Move focus into the dialog on open, trap Tab inside, close on Escape, and restore focus to the trigger on close.\n`,
  },
  {
    slug: 'contrast',
    uri: 'webability://guides/contrast',
    name: 'Color Contrast',
    description: 'WCAG 1.4.3 / 1.4.11 contrast minimums for text, icons, and focus indicators.',
    mimeType: 'text/markdown',
    body: `# Color Contrast\n\n- Normal text (< 24px or < 18.66px bold): minimum **4.5:1** against its effective opaque background.\n- Large text (>= 24px, or >= 18.66px bold): minimum **3:1**.\n- UI borders, icons, and focus indicators: minimum **3:1** against adjacent colors.\n- Composite translucent \`rgba()\` backgrounds over ancestors before measuring.\n`,
  },
  {
    slug: 'headings-landmarks',
    uri: 'webability://guides/headings-landmarks',
    name: 'Headings & Landmarks',
    description: 'WCAG 1.3.1 / 2.4.1 structural navigation rules for semantic regions and outlines.',
    mimeType: 'text/markdown',
    body: `# Headings & Landmarks\n\n- Wrap page regions in \`<header>\`, \`<nav>\`, \`<main>\`, \`<footer>\`, and label duplicate landmarks with \`aria-label\`.\n- Use one \`<h1>\` describing the main page purpose and avoid skipping heading levels.\n- Provide a "Skip to main content" link as the first focusable element.\n`,
  },
  {
    slug: 'tables',
    uri: 'webability://guides/tables',
    name: 'Data Tables',
    description: 'WCAG 1.3.1 guidance for headers, scope attributes, captions, and scroll wrappers.',
    mimeType: 'text/markdown',
    body: `# Data Tables\n\n- Use \`<caption>\` (or \`aria-label\`) to summarize table purpose.\n- Mark column/row headers with \`<th scope="col">\` or \`<th scope="row">\`.\n- Wrap wide responsive tables in a scrollable container with \`tabindex="0"\` and \`role="region"\`.\n- Do not use \`<table>\` for visual layout.\n`,
  },
]

export function listRemediationGuideResources() {
  return REMEDIATION_GUIDES.map(({ uri, name, description, mimeType }) => ({
    uri,
    name,
    description,
    mimeType,
  }))
}

export function readRemediationGuide(uri: string) {
  const guide = REMEDIATION_GUIDES.find((g) => g.uri === uri)
  if (!guide) return null
  return {
    contents: [{ uri: guide.uri, mimeType: guide.mimeType, text: guide.body }],
  }
}
