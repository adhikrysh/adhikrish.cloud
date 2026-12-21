# brain

One collection of Markdown notes. Topics are labels. Search before writing and update the existing explanation. Give a reader starting from zero the question, why it matters, an example, and what remains uncertain. Keep original reasoning and corrections. Never store credentials.

- GET /api/_brain?q=words searches title and body with extra weight for the title. Optional topic, offset and archive=1 (archived only). Follow next_offset until null.
- GET /api/_brain/<id> returns the Markdown body, revision, resolved links and backlinks. GET /api/_brain/graph gives nodes and edges.
- POST /api/_brain with title, topic and body. Use [[title]] or [[title|label]], Markdown images and PDF links.
- PUT /api/_brain/<id> with title, topic, body and the revision you read. On 409 reread before reconciling changes. Old titles still resolve. Only set archived to 1 or 0 when asked.
