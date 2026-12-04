# Afterglow UI

Use [the shared tokens](../web/shared/tokens.css) for Afterglow's desktop windows, tray flyout, player bar and quick settings. Edit the values there. The desktop styles load that file directly and the installer ships it alongside the app. The two view controls load one stylesheet per page through [tokens.js](../web/shared/tokens.js).

**Colour and glass.** Start with the near-black canvas and light text. Use muted text for descriptions and faint text for lower-priority details. Use the 6% white glass fill, 10% white hairline and 16 px blur for cards. Hover raises the fill to 11% and the line to 18%. Floating bars use the same 34% charcoal fill, 22 px blur and 14% white inset ring. The quick panel uses a darker, more opaque fill and a 50 px blur to stay readable over lyrics. Keep the soft shadow with its surface.

**Type and spacing.** Most desktop UI text sits between 11 and 15 px. Use the larger sizes for song and page titles and the mono stack for keycaps and settings values. Home and the flyout use Inter, Settings uses the platform UI stack, and the two in-view controls scale with the viewport. Start with 4, 8, 12 and 16 px for gaps and padding. Use the existing smaller values for tight controls and larger values for breathing room. Use the matching corner token for the surface. Use fully rounded corners for pills and circular controls.

**Controls.** Use the white selected segment with dark text for a definite choice inside a small group. White also marks the primary action in Home and the flyout and the play disc. Keep surrounding icon buttons quiet with round glass surfaces and a brighter hover state. Settings and Quick Settings use a recessed track for segments and dropdowns, a white on-state with a dark switch thumb, and a white slider fill and thumb against a 20% white track. Keep the keyboard focus ring visible.

**Song colour.** Let the album colour, or the user's fixed accent where supported, tint the ambient glow, playback highlights and view accents. Home and the flyout use an amber fallback. Preserve the white settings controls so their states read consistently across tracks.

**Motion.** Use short fades and small movements to show what changed. Respect the system's reduced-motion preference and the in-view setting. Disable scale, slide and looping effects where the relevant preference applies. A brief opacity change can keep the player bar's visibility clear.
