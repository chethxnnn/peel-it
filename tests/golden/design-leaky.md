---
version: alpha
name: "Field Notes"
description: "Design system extracted by Peel It from https://blog.test/ on 2026-12-09."
colors:
  primary: "#dc2626"
  on-primary: "#ffffff"
  background: "#ffffff"
  on-background: "#141414"
  on-surface-variant: "#646464"
typography:
  display-lg:
    fontFamily: Georgia
    fontSize: 34px
    fontWeight: 700
    lineHeight: normal
  body-md:
    fontFamily: Georgia
    fontSize: 17px
    fontWeight: 400
    lineHeight: normal
rounded:
  sm: 6px
spacing:
  xs: 6px
  sm: 9px
  md: 10px
  lg: 14px
  xl: 20px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.sm}"
    padding: "10px 20px"
    height: "40px"
    typography: "{typography.body-md}"
  input:
    backgroundColor: "{colors.background}"
    textColor: "{colors.on-background}"
    height: "21px"
---

# Field Notes

## Overview

A light interface set in Georgia. Primary colour taken from the main call-to-action button. Spacing is irregular: no 4px or 8px grid (20% of values are multiples of 4). Reuse the scale values as they are. Every value below was measured from the live page, not guessed; when a token is missing, the page did not use it often enough to count.

## Colors

- **primary** `#dc2626`
- **on-primary** `#ffffff`
- **background** `#ffffff`
- **on-background** `#141414`
- **on-surface-variant** `#646464`

Body text on background has a contrast of 18.4:1; primary on its text colour 4.8:1.

## Typography

| Level | Family | Size | Weight | Line height |
|---|---|---|---|---|
| display-lg | Georgia | 34px | 700 | normal |
| body-md | Georgia | 17px | 400 | normal |

## Layout

Spacing is irregular (no 4px or 8px grid); use the scale values as they are. Scale: 6px, 9px, 10px, 14px, 20px.

## Shapes

Corner radii: sm 6px.

## Components

### button-primary

- backgroundColor: `{colors.primary}`
- textColor: `{colors.on-primary}`
- rounded: `{rounded.sm}`
- padding: `10px 20px`
- height: `40px`
- typography: `{typography.body-md}`

### input

- backgroundColor: `{colors.background}`
- textColor: `{colors.on-background}`
- height: `21px`

## Do's and Don'ts

- Do use `{colors.primary}` for the one main action on a screen; it is reserved for that on the source page.
- Do reuse the spacing scale values (6px, 9px, 10px, 14px, 20px); the site has no strict grid.
- Do set text in Georgia; don't introduce a new typeface.
- Don't invent colours: pick from the palette above, or derive tints from it.
- Don't mix radii outside the scale (6px).
