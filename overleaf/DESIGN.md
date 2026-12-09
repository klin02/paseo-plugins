# Design

## Source of truth
Active, 2026-11-15. Overleaf standalone screen and bound project cards.
Evidence: client/library.tsx, client/overleaf.tsx, shared/contracts.ts,
README.md, test-results/bound-only-{desktop,compact}.png (previous navigation),
and test-results/project-actions-{desktop,compact}.png (current inline actions).

## Brand
Plain, compact tools for paper authors. Show direction and pending confirmation.
Use Paseo theme tokens; avoid decorative panels and ambiguous Sync buttons.

## Product goals
Run common Pull, Push and History label actions from the bound project list.
Preserve explicit file decisions, independent Git snapshots, ignores and identity checks.
Show unbound candidates only in the explicit binding picker.

## Personas and jobs
Authors edit locally and collaborate on Overleaf from desktop or phone.
They inspect changes, upload selected files, and mark remote history versions.

## Information architecture
One account/bound-project screen. Each bound project owns its action toolbar,
inline previews, History labels, optional settings and Git history sections.
The binding picker remains a separate temporary screen.

## Design principles
Common actions are visible on every bound project. Details expand in place.
Pull and Push keep their existing preview-then-confirm flows.
Tagging a remote version does not upload or download project files.

## Visual language
Use existing theme foreground, foregroundMuted, accent, border and surface tokens.
Use existing 8px rounded buttons, 12px cards, 8–12px gaps, no new dependencies.

## Components
Reuse OverleafPanel as an inline project action component, replacing its separate
screen wrapper. Existing file decisions/difference viewer/history are retained.
Settings and history labels expand below the toolbar; forms use TextInput.

## Accessibility
Buttons retain accessibilityRole and readable labels. Inputs have explicit labels.
Errors use alert role. Project names and paths remain selectable. No hover-only actions.

## Responsive behavior
Toolbar wraps on narrow screens. Cards use the parent scroll area, with no nested
full-screen ScrollView. Verify desktop and 390px dark-theme layouts.

## Interaction states
Load local status without opening a remote project. Disable actions while busy or
status is unknown. Errors remain in their project card. Labels load only on request.
Unknown modification dates never masquerade as sorted data.

## Content voice
Chinese, with Pull, Push, History and Git kept distinct. Explain remote changes
and local confirmation directly. Do not describe local Git snapshots as remote labels.

## Implementation constraints
React Native primitives, useRpc contracts, pinned LeafRelay 0.2.10, Node 24.
No automatic Push, writable replicas, new dependencies or real-project test writes.
Run typecheck, existing regressions, label/RPC regressions and fixture UI checks.

## Open questions
None blocking. Automatic Push labels and label deletion are outside this change.

## Change plan
1. Run existing regression tests before moving the UI.
2. Remove separate selected-project navigation and render existing actions inline.
3. Collapse settings/Git details, retain safety checks and explicit apply controls.
4. Add bounded History label backend/contracts and an inline label form/list.
5. Verify actual installed plugin against isolated localhost fixtures, then reload.
