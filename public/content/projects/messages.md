# messages

someone tags you in a group chat asking if you can send them the slides. by the time you open whatsapp there are fifty more messages and everyone's talking about dinner. the one message you actually needed to see is somewhere up there.

i built a whatsapp inbox that takes me straight to that question. i can open it on my phone, go looking for the slides on my laptop and still see who i owe a reply to.

## what gets into priority

every private chat goes in. a group gets in when someone tags me by name and i haven't read the tag yet. a reply on its own doesn't count. pinning a chat moves it up the list. archiving it takes it out of priority.

the tricky bit is that the bridge i use adds you to the list of people mentioned whenever someone replies to you. so for a reply to one of my messages, i also check whether there's a link to me in the message itself. then i show the newest unread tag in the inbox, even if the last message was about dinner.

## when i'm done with a message

i use unread as a to-do list. opening a chat in messages leaves it unread. i can scroll back, play a voice note and start typing a reply. if i hit send and it fails, the chat stays unread.

once whatsapp confirms the send, the inbox marks the conversation read up to my reply. if you asked me a second question while the first answer was on its way, i still see an unread chat. i can also mark it read myself.

whether you read my reply is a separate question. when whatsapp sends a read receipt, i can see blue ticks in a private chat or open a group message to see who read it and when.

## where the messages live

whatsapp lets you link another device to your account. mine is an <a href="/src/adhikrish-cloud">old thinkpad</a>. two open source projects do most of the work of talking to whatsapp. whatsmeow handles the connection and encryption. mautrix-whatsapp translates what happens on whatsapp into events my code can use.

<figure class="diagram">
<svg viewBox="0 0 600 156" role="img" aria-label="whatsapp exchanges messages with a linked thinkpad. its bridge and local message store serve the browser through a private gateway.">
<defs><marker id="messages-tip" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto-start-reverse"><path class="d-arrow" d="M0 0L6 3L0 6Z"/></marker></defs>
<g text-anchor="middle">
<rect class="d-box" x="4" y="44" width="118" height="68" rx="6"/>
<text class="d-t" x="63" y="83">whatsapp</text>
<rect class="d-store" x="173" y="4" width="254" height="148" rx="8"/>
<text class="d-t" x="300" y="32">thinkpad</text>
<text class="d-s" x="300" y="61">whatsmeow + mautrix-whatsapp</text>
<text class="d-s" x="300" y="82">go adapter</text>
<text class="d-s" x="300" y="103">sqlite history and search</text>
<text class="d-s" x="300" y="124">node gateway</text>
<rect class="d-box" x="478" y="44" width="118" height="68" rx="6"/>
<text class="d-t" x="537" y="73">my inbox</text>
<text class="d-s" x="537" y="92">in the browser</text>
<path class="d-line" d="M125 78H170" marker-start="url(#messages-tip)" marker-end="url(#messages-tip)"/>
<path class="d-line" d="M430 78H475" marker-start="url(#messages-tip)" marker-end="url(#messages-tip)"/>
</g>
</svg>
<figcaption>the whatsapp connection today (schematic). the thinkpad is a linked device, so it can read and store the messages it receives.</figcaption>
</figure>

i wrote the adapter in go. it stores the messages the laptop receives in sqlite and keeps the attachments on disk. the bridge was built for matrix, but the adapter implements the parts of matrix it needs, so i don't have to run a separate matrix server.

the web app talks to a node gateway on the laptop through cloudflare tunnel. the gateway checks who's signed in. whatsapp's end-to-end encryption ends at the laptop. the browser connection is separate and passes through cloudflare.

say i remember who sent the slides and roughly when, but i can't remember the filename. i can filter by sender, date and file type, then jump back into the conversation around the file. the search runs on the laptop.

## what did i say i'd do?

eventually i'd like to ask my personal agent what i told people i'd get back to them on. the interesting part is figuring out what i've already done. i might promise you the slides in the group, send them to you privately and get a thank you on a different app.

today the inbox works with whatsapp. i'd like to connect the other apps and have <a href="/src/senior-intern">senior intern</a> show me the promises that are still open, each linked to the conversation so i can check for myself.
