# Auctioneer photo delivery

Outbound photo MIME types and filenames follow the actual JPEG, PNG, WebP,
GIF, or AVIF signature. Accepted originals at most 20 MiB retain their bytes.
Unsupported formats and larger images are converted to JPEG within the same
delivery checkpoint. HEIC originals use the existing HEIC decoder, including
deployments where Sharp lacks HEVC support. Generic binary storage metadata is
accepted only when the downloaded bytes can be identified or decoded as an
image. Conversion changes the delivery payload while retaining the source
original. A conversion failure names the photo's position and a safe format
description for support to review the frozen delivery.

Known Auctioneer photo, event, customer, description, service, and category
refusals provide an actionable message. Dynamic provider MIME strings and
unrecognized errors remain private. Retrying continues the saved delivery
checkpoints, so editing the report does not replace an existing delivery's
frozen photos or lot details.

## Reconnect a replacement Schedule A report

In **Super Admin → Approved Reports**, find the released Asset or Lot Listing
and choose **Auctioneer**. Check the contract, VIN or serial, both lot numbers
and photo count. **Reconnect** restores the link without sending anything.
The report keeps its local number. Auctioneer keeps its own number, including
on the condition report PDF sent back to Auctioneer.

Only use this for a single, unsplit lot when the original report was deleted
before delivery and a replacement was created. The owner, contract, assignment,
lot, submission and serial must match exactly one pending assignment. Stop and
review the original records if the match is ambiguous or a transfer was already
attempted. Never create a second lot to get around a failed check.

To transfer, select the destination, add a note for Operations if applicable,
choose **Review transfer**, confirm the lot and destination, then choose
**Send to Auctioneer**. This queues the normal delivery and leaves the contract
open. The owner can also send from My Reports. If a response is interrupted,
reopen **Auctioneer** to check the status before taking any further action.

The Super Admin endpoint `POST /api/admin/reports/:id/auctioneer-recovery`
accepts `check`, `reconnect` and `send`. Mutations require the latest returned
revision. Both actions check the assignment again under the contract lock.
The original upload identity, previous report ID and recovery actor are retained
on the work item. Reconnect never submits a delivery job.
