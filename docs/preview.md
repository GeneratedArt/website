# Ad-hoc artwork preview

The authenticated project preview POST accepts a token_hash of 0x followed by 64 hex digits.
Only the artist who owns the project, a curator or a steward can request a capture.
Unknown slugs return 404. Cross-owner requests without a privileged role return 403.
An approved, live or sold_out project must have a stored bundle_cid matching the renderer
input filter. Other states and missing or incompatible identifiers return 409.

A successful response acknowledges a queued job. The API obtains the CID from D1 and
constructs the existing previews/<slug>/<token_hash>.png key. The browser navigates
directly to the renderer. It requires a successful HTTP response and a ga:preview message
from the top-level window within the 25-second signal window. Navigation has its own
30-second limit. Failed attempts do not replace the existing image. The queue retries
according to its configured policy, including for old jobs without a CID.

The artist controls the readiness signal. It cannot prove visual quality or provenance.
CID shape alone cannot establish that the gateway serves a directory with index.html.
The same key can be reused across releases. Check the stored CID metadata before
using any image as evidence. Mint fallback policy and the embedded viewer remain separate.

## Validation and recovery

Run `node --test tests/preview.test.mjs` from the root with Node 24.
The test uses in-memory D1, browser and bucket doubles. It exercises the queue producer
after input validation and the actual capture handler. It does not run the HTTP middleware.
Before release, typecheck both Workers, verify role enforcement through the HTTP route
and exercise an approved synthetic release with a real browser in an isolated environment.
Confirm failed captures do not write to the bucket. Check the directory layout independently.

If a release is unavailable, repair its pin through the normal release process before
requesting a new preview. Avoid replaying payloads with missing CIDs. Coordinate rollback
of both Workers via a reviewed revert and account for queued jobs before switching versions.
No schema, binding or cache migration is included.
