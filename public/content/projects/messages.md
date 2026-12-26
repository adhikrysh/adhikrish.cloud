# consolidated messages

you remember who you had a conversation with. do you remember which app you had it on?

i find it ridiculous that i can have twenty apps on the same phone just to talk to people. i want one inbox where i can look someone up, see our conversations and reply wherever they wrote to me.

i started with whatsapp. the inbox lives at messages.adhikrish.cloud.

## what did i say i'd do?

there's a question i'd love to be able to ask my personal agent at the end of the day. what did i tell people i'd get back to them on?

think about how much context you'd need to answer that well. i might agree to send you something in a group chat, send it to you privately and hear back from you on a different app. if my agent can only read the group chat, it's going to remind me to do something i've already done.

that's why i want to give it access to my conversations across apps. i'd like to see the messages it based its answer on, right next to the things it thinks i still owe people.

## how it works today

whatsapp lets you link another device to your account. in this case the device is an <a href="/src/adhikrish-cloud">old thinkpad</a>. a library called whatsmeow handles the connection and the encryption. i use an existing bridge called mautrix-whatsapp to translate what happens on whatsapp into events my code can work with.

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

i wrote an adapter in go that keeps a searchable copy of the conversations in sqlite, a database on the laptop. the browser talks to it through a private gateway. i can narrow a search down to who sent something, roughly when and whether it was a photo, a file or a text. then i can open the messages on either side of the result to see what we were talking about.

building my own inbox also means i get to decide what deserves my attention. i want to see a group if someone replies to me or mentions me, even if fifty other messages have come in since. so the priority view checks the unread history of a group instead of just the last message. i can pin the groups i always want to see.

## what i'd like to open in the morning

today the inbox works with whatsapp. one problem with adding more apps is figuring out when two accounts belong to the same person. two people can have the same name. one person can have three numbers.

eventually i'd like to open my plan for the day in <a href="/src/senior-intern">senior intern</a> and see the promises i made yesterday alongside the work i already had planned. if i need to reply, i want to do it right there and have it reach you in the app you chose.
