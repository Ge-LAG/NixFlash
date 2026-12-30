<a id="vision-de-nixflash"></a>

# NixFlash vision

**Foundations approved by the product owner on December 25, 2026.** Features remain objectives until their evidence has been published.

<!-- FONDATIONS:DEBUT -->
<a id="partie-a--fondations"></a>

## Part A · Foundations

<a id="la-promesse"></a>

### The promise

I choose my NixOS configuration and the machine it is intended for. NixFlash helps me prepare either a medium that will run my system directly or a drive that will install it onto another disk. I can also leave with just the image.

<a id="pour-qui"></a>

### Who it is for

- Someone setting up a Raspberry Pi from their computer wants to find their desktop and settings at first boot. They give up if they have to guess which drivers or files are missing.
- Someone reinstalling a PC wants to prepare the drive at home and then be able to work on-site without a connection. They give up if they might lose the contents of the wrong disk.
- Someone maintaining several configurations wants to know which revision produced each medium and be able to recreate an image without having to reconstruct settings from memory.

<a id="ce-qui-nest-pas-négociable"></a>

### What is non-negotiable

The software explains what it is about to read, execute and erase. If there is any doubt about the destination, it blocks writing. Permission to build an image does not authorize any erasure. No personal secret should appear in shared files, reports or generic images.

<a id="ce-que-le-produit-ne-sera-jamais"></a>

### What the product will never be

A tool that erases in the background, silently transforms a configuration designed for different hardware, or promises that a computer will boot merely on the strength of a successful copy.

<a id="comment-saura-t-on-que-cest-réussi"></a>

### How we will know it has succeeded

R1. Before building, I can name the machine, the selected version and the type of medium I will obtain. If any information is missing, I know the next useful action.

R2. I can export a verifiable image without connecting removable media. I can find its size, fingerprint and the revision used.

R3. If I remove a card, connect another medium or select a disk in use, writing either does not begin or stops. The software asks me to make a new selection.

R4. An image that differs on read-back or an interrupted operation produces an explicit failure. I know whether I need to start again from the beginning.

R5. With the reference profile, I can sign in to the Raspberry Pi, use the intended desktop, and find my settings again after rebooting.

R6. From a drive prepared in advance, I can install the chosen system without a network connection and then boot without the drive. The second disk retains its contents intact.

R7. I can share the redacted diagnostic report without exposing my credentials, home directory path, or the address of a private repository.

<a id="comment-arbitrer"></a>

### How to make tradeoffs

Protecting data takes precedence over speed. Establishing the actual observed result takes precedence over displaying a success. A feature limited to tested hardware is preferable to broader assumed compatibility.

<a id="décisions-déjà-prises"></a>

### Decisions already made

The following three directions reflect the initial request. They remain subject to approval of this section.

- D1. For the Raspberry Pi, prepare a card containing the final system directly, to avoid a second installation on the small screen.
- D2. For a PC being set up, distinguish the drive that boots the installer from the disk that will receive the system. The final destination will only be selected on that PC.
- D3. Start with the complete configuration provided by the person, to preserve their choices and avoid entering them again.

<a id="ce-que-le-po-garde-pour-lui"></a>

### What the PO retains responsibility for

The product owner decides changes to the promise, financial commitments, choice of license and publication of releases. Only the person present at the machine can confirm erasure of the medium they have identified.

<a id="ce-que-seul-un-humain-peut-juger"></a>

### What only a human can judge

The readability of warnings, recognition of two similar readers and actual desktop comfort on the small screen require human tests. A simulation does not validate the Raspberry Pi touchscreen.

<!-- FONDATIONS:FIN -->

<a id="partie-b--vision-vivante"></a>

## Part B · Living vision

<a id="les-parcours-attendus"></a>

### Expected workflows

P1. I select a local project and see two possible machines. I recognize the desired profile and its architecture. If my computer cannot build it, I read what is missing before selecting a card.

P2. I build an image without a card reader. I follow the stages, can stop the computation, and retrieve a complete file with its data sheet. An incomplete file remains marked as such.

P3. I select my microSD card from two media with the same capacity. The summary names the target and reminds me that its contents will be lost. If I swap the cards just before confirming, the selection expires.

P4. The copy finishes, then read-back begins. A difference, disconnection or cancellation leaves a clear recovery instruction. I can keep the image to try again.

P5. On the Pi, I sign in and check the touchscreen. If the primary desktop fails, I can select the fallback desktop. I repeat the test after booting without an external display.

P6. I boot the PC from the drive without an Internet connection, find the intended profile and select the installation disk. I must confirm this second erasure. I remove the drive and check that the PC reboots on its own.

P7. If the build fails, I consult the local details and then preview a shareable report. Private data stays on my machine and nothing is sent automatically.

<a id="les-grandes-fonctions"></a>

### Major functions

Select a trusted configuration, check prerequisites, build and keep an image, identify the medium, write and then read back, prepare first access and guide testing. Installation onto a disk happens in a separate stage on the target machine.

<a id="lexpérience-et-le-ton"></a>

### Experience and tone

The desktop follows the system language and offers a persistent choice of French or English. The screens always distinguish the source, the destination machine and the medium to be erased. Each error names the stage, what has changed and what can be resumed. Color is never the sole carrier of an alert.

<a id="hypothèses-de-lagent-po"></a>

### Product owner agent hypotheses

Hypothesis 1. Start on a Linux workstation, with a local project whose versions are pinned. This limit allows the workflow to be tested end to end before adding connections to hosting services.

Hypothesis 2. Start with a Raspberry Pi 5 image and a drive for a recent 64-bit PC. Each will have its own validation protocol.

Hypothesis 3. First offer a desktop interface that works with an ordinary keyboard, then assess use from a small touchscreen.

<a id="pistes-retenues-pour-la-suite"></a>

### Directions retained for later

The selected repository defines the available profiles. People can open their existing clone or [import a GitHub branch](docs/PROFILES.md). Evaluate further Git hosts, Windows usage, encrypted installations and remote deployment after local validation.

<a id="journal-des-évolutions"></a>

## Change log

<!-- JOURNAL -->

- 2026-12-30 · Extend the local desktop workflow to cover version history, verified image copies, signed closure archives and independent encrypted snapshots. A project can move. A version can be restored without an earlier snapshot. An image remains distinct from its system closure. Cleaning up is a separate, supervised decision. Hardware evidence remains a separate qualification.

- 2026-12-25 · Part A and decisions D1–D3 approved. Virtual M1–M4 MVP, synthetic images accepted for initial evidence, Rust/Tauri 2/React stack confirmed. No test on physical media authorized.
