# messages

the current [source code](https://github.com/adhikrysh/messages) uses telegram web a. telegram loads chats on demand. for whatsapp, a cloudflare durable object runs baileys and stores the linked device’s history. the notes below describe the original thinkpad version.

i find it ridiculous that you can have twenty apps on the same phone just to talk to people. i want to be able to look someone up, see all our conversations and reply to them wherever they messaged me.

i want my personal agent to be able to do the same thing.

## what did i say i'd do?

one of the first things i'd like to ask <a href="/src/senior-intern">senior intern</a> is what i told people i'd get back to them on.

there's a fair bit of my life in senior intern already. my plans for the week, my notes, who i know and how i met them. but a lot of what i agree to do for other people only ever comes up in conversation.

so i have to remember to tell my agent what i want it to remind me of. and i've already written it down once, in a message to the person i said i'd do it for.

i'd like it to be able to go through the same conversations i can, check what i've already followed up on and link me to the messages it's basing its answer on. whether i've gotten back to someone is a question about the person. why should it matter which app i used?

## the first version

i'm happy to give a model running in the cloud access to my messages. i also want to be the one who decides which agents get access and what they can do with it. i didn't want to route every conversation through another company's messaging service just to get everything into one inbox.

i started with whatsapp. one of the first things i asked when i was building this was why we needed to store any messages at all. i thought whatsapp desktop just read them off a server.

when i linked my <a href="/src/adhikrish-cloud">old thinkpad</a> to whatsapp, it became another device on my account. whatsapp sends it an encrypted copy of each new message. the laptop decrypts it and keeps it so i can search it later. now i can close the browser on my phone, open it on my laptop and query the same database.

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
<figcaption>how the first inbox worked (schematic). the thinkpad stays connected to whatsapp when i close the browser.</figcaption>
</figure>

two open source projects do most of the work here. <a href="https://github.com/tulir/whatsmeow">whatsmeow</a> talks to whatsapp and handles the encryption. <a href="https://github.com/mautrix/whatsapp">mautrix-whatsapp</a> was built to get those conversations into another messaging system called matrix.

i wanted to reuse all the work they'd done getting whatsapp to work without having to run a whole matrix server. so i wrote an adapter in go that implements the parts of matrix the bridge calls. it writes the messages to sqlite, keeps the attachments on disk and lets me search the history. when i reply, the adapter hands the message back to the bridge to send through whatsapp.

whatsapp's end-to-end encryption ends at the thinkpad. i use cloudflare access to sign in and a cloudflare tunnel to reach the gateway on the laptop. that means cloudflare handles the traffic between my browser and the gateway.

## what the first version could do

i can use messages for whatsapp. i can search by who sent something, when they sent it and what kind of file it was, then open the conversation around it.

i also got to change a couple of things that annoy me about messaging apps. i use unread as a to-do list, so opening a chat leaves it unread. once whatsapp confirms my reply, messages marks the chat read up to that reply. my priority inbox is all my unarchived dms and any unarchived group where i have an unread tag. tapping the group takes me to the tag.

the part i still need to figure out as i connect more apps is how to tell when two accounts belong to the same person. i'd like to get that right before i have senior intern telling me who i owe a reply to. it doesn't have access to this inbox yet.
