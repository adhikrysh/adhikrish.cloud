# brain

One collection of Markdown notes. Topics are labels. Search before writing and update the existing explanation. Give a reader starting from zero the question, why it matters, an example, and what remains uncertain. Keep original reasoning and corrections. Never store credentials.

- GET /api/_brain?q=words searches title and body with extra weight for the title. Optional topic, offset and archive=1 (archived only). Follow next_offset until null.
- GET /api/_brain/<id> returns the Markdown body, revision, resolved links and backlinks. GET /api/_brain/graph gives nodes and edges.
- POST /api/_brain with title, topic and body. Use [[title]] or [[title|label]], Markdown images and PDF links.
- PUT /api/_brain/<id> with title, topic, body and the revision you read. On 409 reread before reconciling changes. Old titles still resolve. Only set archived to 1 or 0 when asked.

## Graph

Open /brain to explore the collection or /brain/graph?local=<id> for a note’s neighborhood. Drag a node to move it or the background to pan. Hover to trace connections. Click to open a note, or right-click for actions. On touch, tap to select, tap again to open, and pinch to zoom. The arrow keys pan, + and - zoom, and / searches. Choose locate to center a result.

Graph settings filter titles and topics. Use `topic:"machine learning" -title:draft` to combine a phrase and an exclusion. Groups use the same filters. Display and force preferences stay in the browser. Playback follows database insertion order, so imported notes appear in import order.

GET /api/_brain/graph?details=1 adds unresolved wikilinks, inline tags and Markdown attachments (HTTPS images, PDFs and Drive files). These and topics are optional graph nodes. Only notes have database IDs.
