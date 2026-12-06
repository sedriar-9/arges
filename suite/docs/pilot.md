# Pilot and agency acceptance (Phase 7)

The spec's last gate is **agency acceptance**: people at one agency use ARGES
for real work and confirm it does what they need. That cannot be done by the
developers; this page is the plan for it.

## 1. Synthetic first (half a day)

On a spare Chrome profile:

1. Load `suite/ready-to-load/` (chrome://extensions → Developer mode → Load
   unpacked).
2. Create a vault, then **Add demo data** on the overview.
3. Walk the definition-of-done path (spec §10) with the demo clients:
   import a spreadsheet (SheetFlow), choose a client, read a passport image
   (SmartCopy), prepare a checklist export (DocReady), fill a test form with
   preview (side panel → Fill), check it (Check), save portal links (DeskFlow),
   record a short guide (side panel → Record), watch a status area
   (side panel → Watch), draft a message (Reply), save an email from Gmail
   (side panel → Save email) and link it.
4. Export a backup, delete all local data, restore the backup, and confirm the
   clients, documents, guides and linked emails are back.

Note anything confusing or broken in the feedback sheet below.

## 2. Real records (one agency, two weeks)

* Get the agency's written go-ahead and check the privacy page
  ([privacy/README.md](privacy/README.md)) against its obligations.
* One or two staff, one Chrome profile each, real clients they already handle.
* Grant site access only for the portals they actually use.
* Keep using the agency's existing process alongside ARGES; ARGES never
  submits anything, so a person still reviews and submits every form.

## 3. What to measure (by hand, no telemetry)

ARGES does not collect usage data. Record these in a shared sheet:

| Measure | How |
|---|---|
| Median time to enter one application form | Time 5 forms by hand and 5 with Fill |
| Errors caught before submission | Count DocMatch mismatches that were real problems |
| Tasks completed on time | Tasks marked done before their due date |
| OCR review rate | Passport fields that needed correcting / fields read |
| Failures | Any page where Fill, Watch, Record or Save email did not work: site, what happened, screenshot without client data |

## 4. Acceptance

The pilot passes when the agency confirms in writing that:

* the definition-of-done path works on their computers;
* no client data appeared somewhere it should not;
* backup and restore worked on their machine;
* there are no open critical defects (data loss, wrong client's data, anything
  submitted or sent without a person).

Record the result in the release notes ([release/README.md](release/README.md)).

## Feedback sheet columns

Date · Person · Tool · What you tried · What happened · Expected · Severity
(critical / major / minor) · Screenshot (no client data).
