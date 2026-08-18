# Design

## Theme Direction

Light theme only. Trustworthy, corporate, Stripe/Linear-grade product UI. Restrained color strategy: tinted neutrals + one blue accent carried by primary actions, current selection, state indicators.

Physical scene: bir pazarlamacı/operasyon uzmanı, gün içi parlak ofis ışığında ya da dizüstünde, uzun süre bu panelde. Beyaz yüzey + kraliyet mavisi eylem noktaları, uzun oturumlarda göz yormaz, veri arka plana çeker.

## Colors (OKLCH user-alt; hex kanonik)

- Canvas: `#f5f8fc` (bezelye mavisine tint edilmiş beyaz)
- Surface: `#ffffff`
- Secondary surface (sidebar/toolbar): `#eef3fa`
- Input surface: `#ffffff`
- Border: `#e2e9f2`
- Border strong: `#cfd9e6`
- Text primary: `#12233f` (saf siyah değil, lacivert tint)
- Text secondary: `#5a6b85`
- Text muted: `#8b98ad`
- Accent (royal blue): `#1d4ed8` — hover `#1633a5`, focus ring `rgba(29,78,216,0.35)`
- Accent soft bg: `#eaf0fd`
- Sky secondary accent: `#0ea5e9`
- Success: `#15803d` (`#16a34a` üzerinde), Success soft bg `#e7f6ed`
- Danger: `#ca2b2f` (`#dc2626` soft'a), Danger soft bg `#fdecec`
- Warning: `#b45309`, Warning soft bg `#fdf3e3`
- White on accent: `#ffffff` (kraliyet mavisi üzerinde AA)

## Typography

- Family: `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif`
- Scale (rem, ratio ~1.2): 11px (overline), 12px (hint/label), 13px (secondary), 14px (base body/table), 15px (nav), 16px (card title), 20px (page heading), 26px (stat value)
- Weights: 400 body, 500 medium controls, 600 semibold labels/headings, 700 bold page titles
- Line-height 1.5 body; 1.25 headings; prose genişliği 65–75ch

## Elevation

- Card: 1px border + 0 shadow (ínce); hover panel/grid kartlarında 0 1px 2px `rgba(18,35,63,0.05)`
- Topbar/modals: 0 2px 12px `rgba(18,35,63,0.08)`
- Radius: 8px input/btn, 10px kart, 14px modal/page-yüzeyi

## Components

- Button: `.btn` 8px radius, 14px/600; `.btn-primary` = accent bg; `.btn-secondary` = `#eef3fa` bg + border; `.btn-danger` = danger; `.btn-sm` in tables; disabled 0.55 opacity
- Form field: white bg, 1px border, 8px radius; focus: 2px accent ring (`box-shadow 0 0 0 3px`) + border accent
- Table: th 12px uppercase outline-letter, td 14px; row hover `#f6f9fe`; zuklere divider yerine satır altı çizgi
- Badge: 11px/600 pill, tinted bg + on-color text
- Sidebar: `#ffffff` surface, geniş `border-right`; active item = açık mavi yumuşak arka plan (`#eaf0fd`) + accent text + sol 3px accent indicator? — yasak: side-stripe. Active nav: `background #eaf0fd; color accent; font-weight 600` (stripe'sız)
- Stat card: başlık/etiket servis modeli değil; value `26px/800` navy, label 12px muted

## Layout & Motion

- Grid: primary content `max-width: 1240px`, `padding: 28px 32px`; breakpoint 768'de sidebar drawer'a dönüşür
- Spacing scale: 4/8/12/16/20/24/28 var; kart içi 20–24, kartlar arası 16
- Motion: 150–200ms, ease-out; yalnızca state iletir (hover, focus, loading gururu). Animasyon layout-ölçüsünü tetiklemez (opacity/color/transform shadow). `prefers-reduced-motion` disable.

## Accessibility

- Focus-visible: 2px accent + 2px offset ring tüm interaktiflerde
- Kontrast: text-secondary `#5a6b85` azami 14px üstünde AA; accent üzerindeki beyaz 4.5:1
- `prefers-reduced-motion: reduce` -> tüm geçişler kaldırılır