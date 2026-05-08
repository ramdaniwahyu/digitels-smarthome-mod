---
name: Aureate Engineering Light
colors:
  surface: '#f7f9fb'
  surface-dim: '#d8dadc'
  surface-bright: '#f7f9fb'
  surface-container-lowest: '#ffffff'
  surface-container-low: '#f2f4f6'
  surface-container: '#eceef0'
  surface-container-high: '#e6e8ea'
  surface-container-highest: '#e0e3e5'
  on-surface: '#191c1e'
  on-surface-variant: '#4d4635'
  inverse-surface: '#2d3133'
  inverse-on-surface: '#eff1f3'
  outline: '#7f7663'
  outline-variant: '#d0c5af'
  surface-tint: '#735c00'
  primary: '#735c00'
  on-primary: '#ffffff'
  primary-container: '#d4af37'
  on-primary-container: '#554300'
  inverse-primary: '#e9c349'
  secondary: '#565e74'
  on-secondary: '#ffffff'
  secondary-container: '#dae2fd'
  on-secondary-container: '#5c647a'
  tertiary: '#505f76'
  on-tertiary: '#ffffff'
  tertiary-container: '#a4b4cd'
  on-tertiary-container: '#36465b'
  error: '#ba1a1a'
  on-error: '#ffffff'
  error-container: '#ffdad6'
  on-error-container: '#93000a'
  primary-fixed: '#ffe088'
  primary-fixed-dim: '#e9c349'
  on-primary-fixed: '#241a00'
  on-primary-fixed-variant: '#574500'
  secondary-fixed: '#dae2fd'
  secondary-fixed-dim: '#bec6e0'
  on-secondary-fixed: '#131b2e'
  on-secondary-fixed-variant: '#3f465c'
  tertiary-fixed: '#d3e4fe'
  tertiary-fixed-dim: '#b7c8e1'
  on-tertiary-fixed: '#0b1c30'
  on-tertiary-fixed-variant: '#38485d'
  background: '#f7f9fb'
  on-background: '#191c1e'
  surface-variant: '#e0e3e5'
typography:
  h1:
    fontFamily: Space Grotesk
    fontSize: 48px
    fontWeight: '700'
    lineHeight: '1.1'
    letterSpacing: -0.02em
  h2:
    fontFamily: Space Grotesk
    fontSize: 32px
    fontWeight: '600'
    lineHeight: '1.2'
    letterSpacing: -0.01em
  h3:
    fontFamily: Space Grotesk
    fontSize: 24px
    fontWeight: '600'
    lineHeight: '1.3'
    letterSpacing: 0em
  body-lg:
    fontFamily: Space Grotesk
    fontSize: 18px
    fontWeight: '400'
    lineHeight: '1.6'
    letterSpacing: 0em
  body-md:
    fontFamily: Space Grotesk
    fontSize: 16px
    fontWeight: '400'
    lineHeight: '1.5'
    letterSpacing: 0em
  label-caps:
    fontFamily: Space Grotesk
    fontSize: 12px
    fontWeight: '700'
    lineHeight: '1.4'
    letterSpacing: 0.1em
  mono-label:
    fontFamily: Space Grotesk
    fontSize: 14px
    fontWeight: '500'
    lineHeight: '1.4'
    letterSpacing: -0.01em
rounded:
  sm: 0.125rem
  DEFAULT: 0.25rem
  md: 0.375rem
  lg: 0.5rem
  xl: 0.75rem
  full: 9999px
spacing:
  base: 4px
  xs: 8px
  sm: 16px
  md: 24px
  lg: 48px
  xl: 80px
  gutter: 24px
  margin: 32px
---

## Brand & Style
The brand personality is authoritative, precise, and sophisticated. It bridges the gap between high-end luxury and rigorous aerospace engineering. The UI should evoke a sense of clarity, engineering discipline, and exclusivity.

The design style is **Minimalist-Technical**. It utilizes heavy whitespace to allow complex data to breathe, paired with sharp, intentional accents of gold that signify "premium engineering." The aesthetic avoids decorative flourishes in favor of functional elegance and high-contrast legibility, ensuring the product feels like a professional-grade instrument.

## Colors
The palette is rooted in a foundation of "Solar White" and "Slate." Surfaces transition from pure white (#FFFFFF) to Slate 50 (#F8FAFC) for background depth, with Slate 100 (#F1F5F9) used for inset components or secondary sections. 

The primary accent is Aureate Gold (#D4AF37), used sparingly for high-impact call-to-actions, status indicators, and subtle branding marks. For text and structural elements, Slate 900 (#0F172A) provides maximum contrast, while Slate 500 (#64748B) is used for metadata and secondary labels.

## Typography
Space Grotesk is the sole typeface, chosen for its technical, geometric character that mirrors blueprints and digital displays. 

Headlines use tight tracking and bold weights to command attention. Body text is set with generous line height to ensure readability in data-heavy contexts. A specific "label-caps" style is used for headers of small modules or technical metadata to provide a distinct visual hierarchy without relying on color.

## Layout & Spacing
This design system utilizes a **Fixed Grid** model for desktop dashboards (1280px max-width) and a fluid model for mobile. A 12-column grid is standard, with 24px gutters to maintain a clean, organized structure.

The spacing rhythm is based on a 4px baseline. Use `lg` and `xl` spacing for section breaks to maintain the minimalist, airy aesthetic. Component internal padding should favor the `sm` (16px) and `md` (24px) units to ensure a spacious, high-end feel.

## Elevation & Depth
Depth is achieved primarily through **Tonal Layers** rather than heavy shadows. 

1. **Level 0 (Background):** Pure #FFFFFF.
2. **Level 1 (Cards/Modules):** Slate 50 (#F8FAFC) with a hairline border in Slate 200.
3. **Level 2 (Popovers/Modals):** Pure #FFFFFF with a very soft, diffused Slate 900 shadow (Opacity 4%, Blur 20px).

Avoid heavy dropshadows. The objective is to make the interface feel like a physical, precisely machined object where depth is implied by subtle shifts in surface tone and razor-thin borders.

## Shapes
The shape language is **Soft (0.25rem)**. This slight rounding takes the "edge" off the technical nature of the font, making the professional environment feel modern and premium. 

- Standard components (Buttons, Inputs): 4px radius.
- Large containers (Cards, Modals): 8px radius.
- Status pips and specific indicators: Full pill-shape.
- Decorative Gold accents: Always sharp 90-degree angles to signify precision.

## Components
- **Buttons:** Primary buttons use a solid Gold (#D4AF37) background with White text. Secondary buttons use a Slate 900 stroke with Slate 900 text. All buttons should have a subtle 1px inset border on hover to simulate tactile feedback.
- **Inputs:** Fields use a Slate 50 background and a 1px Slate 200 border. Upon focus, the border transitions to Gold.
- **Cards:** Cards should be flat, using the Level 1 elevation (Slate 50) and a 1px border. No shadows are used for static cards.
- **Chips:** Technical tags use a Slate 100 background with Slate 700 text. High-priority status chips use a Gold background with a 10% opacity tint and solid Gold text.
- **Lists:** Data rows are separated by 1px Slate 100 dividers. Hover states for rows should use a subtle #F8FAFC background shift.
- **Technical Readouts:** Use the "mono-label" typography style for numerical data, ensuring all numbers are vertically aligned for comparative analysis.