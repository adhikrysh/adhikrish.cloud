# messages

i can usually remember who i promised to send something to. good luck getting me to remember whether we were talking on whatsapp or telegram. i wanted to look someone up once, find the conversation and reply in the same place.

the funny thing about building a messaging app is how long you can spend getting a reply bubble right. i'd keep going back to telegram's source code to see how they did things. at some point i figured i might as well use the whole thing.

so i forked [telegram web a](https://github.com/Ajaxy/telegram-tt) and got whatsapp working inside it. the little icon on each photo tells you where you're about to send a message. if you talk to someone on both apps, you'll still see two chats.

## what happens when i close the tab?

the first time i built this, i linked my old thinkpad to whatsapp. i could shut my browser and the laptop would keep getting messages. the trouble was i now had to keep a laptop running to use a website.

i moved that job to cloudflare. the interesting bit is why whatsapp needs it at all and telegram doesn't.

<figure class="diagram">
<svg viewBox="0 0 600 220" role="img" aria-label="telegram web a in the browser connects directly to telegram. whatsapp connects through a cloudflare worker and a durable object running baileys with sqlite storage.">
<defs><marker id="messages-tip" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto-start-reverse"><path class="d-arrow" d="M0 0L6 3L0 6Z"/></marker></defs>
<g text-anchor="middle">
<rect class="d-box" x="4" y="4" width="158" height="210" rx="6"/>
<text class="d-t" x="83" y="99">my browser</text>
<text class="d-s" x="83" y="122">telegram web a</text>
<rect class="d-box" x="458" y="4" width="138" height="64" rx="6"/>
<text class="d-t" x="527" y="41">telegram</text>
<rect class="d-store" x="200" y="94" width="220" height="120" rx="6"/>
<text class="d-t" x="310" y="121">cloudflare worker</text>
<text class="d-s" x="310" y="151">one durable object</text>
<text class="d-s" x="310" y="177">baileys + sqlite</text>
<rect class="d-box" x="458" y="122" width="138" height="64" rx="6"/>
<text class="d-t" x="527" y="159">whatsapp</text>
<path class="d-line" d="M167 36H453" marker-start="url(#messages-tip)" marker-end="url(#messages-tip)"/>
<path class="d-line" d="M167 154H195" marker-start="url(#messages-tip)" marker-end="url(#messages-tip)"/>
<path class="d-line" d="M425 154H453" marker-start="url(#messages-tip)" marker-end="url(#messages-tip)"/>
</g>
</svg>
<figcaption>the arrows show where messages travel. only the bottom path goes through my server.</figcaption>
</figure>

say i scroll back to a conversation from last year. on telegram, the browser can ask telegram for that part of the chat. i don't keep another copy on cloudflare.

on whatsapp, my server is a linked device. [baileys](https://github.com/WhiskeySockets/Baileys) handles the connection. a durable object gives it somewhere to run and a sqlite database to keep the device keys and messages together. when i open the site again, i can search what that device has received. i can ask my phone for older messages, but it doesn't always send them back.

that's also where whatsapp's encryption ends. whoever controls that server can read the messages and send them as me. i put the whole site behind cloudflare access and the worker checks who's signed in before it lets them in.

## what i kept from telegram

i use unread chats as a to-do list. sometimes i just want to see whether i can give someone a quick answer or need to sit down and think about it. option-click on a mac or alt-click on a pc lets me peek at a whatsapp chat without sending a read receipt. opening it normally marks what i've seen as read.

the work i want to keep small is translating between the two apps. the whatsapp adapter gives telegram's chat list, composer and message bubbles the data they expect. the [build](https://github.com/adhikrysh/messages/blob/main/backend/runtime.ts) also adapts how baileys loads webassembly and lowers its history decompression limit to fit cloudflare's runtime. those are two things to check when upgrading.

i'd still like to ask <a href="/src/senior-intern">senior intern</a> what i said i'd get back to people on. it doesn't have access to this inbox yet.

## run your own

[start on your computer](https://github.com/adhikrysh/messages#run-locally) with your own telegram app credentials and a phone to link whatsapp. if you want it running while your computer is off, [deploy your own copy on cloudflare](https://github.com/adhikrysh/messages/blob/main/backend/MAINTAINER.md#cloudflare). keeping the whatsapp connection open can cost money even when you're away.
