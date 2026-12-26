# senior intern

i think most of what we do when we use agents today comes down to giving them context.

think about how much time you spend explaining what you're working on, who someone is, what happened last week and why you made a particular decision. a lot of that information already exists somewhere in your digital life. very little of it makes it into the conversation.

i want to talk to one personal agent throughout my day and bring the number of times i have to open another application down to an absolute minimum.

senior intern is my attempt at figuring out what that takes.

## where does all that context go?

the obvious place to start is to give the agent a way to talk to each app. that's what connectors built with mcp (model context protocol) do. i use one for senior intern too.

but there's a lot of context you generate just talking to the agent. you meet someone, change your mind about something, make a prediction, figure out why a project isn't moving. where does any of that go once the conversation ends?

i wanted a source of truth for my life that both the agent and i could read and write to.

## what it knows about me

i can trace something i'm doing this afternoon all the way back to what i want to do with my life. my daily plans feed into my weekly goals, which feed into my longer term ambitions.

there's a map of the people i've met, where i met them, who introduced us and who knows whom. there's a record of the predictions i've made, how confident i was when i made them and how often i've been wrong.

there's what i'm learning, the connections between those ideas and the things i've had to unlearn. my watch fills in what it knows about my sleep, health and training every hour.

the interesting part is what an agent can do with all of this together.

when i sit down to plan my week, i want it to know what i said mattered to me six months ago, what i've actually spent my time doing since, and what i keep putting off. i want it to be able to call me out on the difference.

## it started as a google sheet

i kept the idea of a tab per subject. the tabs and their rows now live in d1, cloudflare's database. i can add a field to a tab and the agent can look up what changed without me having to ship new code.

<figure class="diagram">
<svg viewBox="0 0 600 206" role="img" aria-label="i can edit records directly or through an agent. senior intern also reads calendars and pulls data from garmin.">
<defs><marker id="intern-tip" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto-start-reverse"><path class="d-arrow" d="M0 0L6 3L0 6Z"/></marker></defs>
<g text-anchor="middle">
<rect class="d-box" x="4" y="5" width="160" height="64" rx="6"/>
<text class="d-t" x="84" y="33">my agent</text>
<text class="d-s" x="84" y="51">via the api</text>
<rect class="d-box" x="4" y="137" width="160" height="64" rx="6"/>
<text class="d-t" x="84" y="165">me</text>
<text class="d-s" x="84" y="183">in the browser</text>
<rect class="d-store" x="214" y="5" width="172" height="196" rx="8"/>
<text class="d-t" x="300" y="46">senior intern</text>
<text class="d-s" x="300" y="78">plans and meetings</text>
<text class="d-s" x="300" y="99">people and notes</text>
<text class="d-s" x="300" y="120">predictions</text>
<text class="d-s" x="300" y="141">health and training</text>
<rect class="d-box" x="436" y="5" width="160" height="64" rx="6"/>
<text class="d-t" x="516" y="33">calendars</text>
<text class="d-s" x="516" y="51">read only</text>
<rect class="d-box" x="436" y="137" width="160" height="64" rx="6"/>
<text class="d-t" x="516" y="165">garmin</text>
<text class="d-s" x="516" y="183">hourly sync</text>
<path class="d-line" d="M167 37H211" marker-start="url(#intern-tip)" marker-end="url(#intern-tip)"/>
<path class="d-line" d="M167 169H211" marker-start="url(#intern-tip)" marker-end="url(#intern-tip)"/>
<path class="d-line" d="M436 37H389" marker-end="url(#intern-tip)"/>
<path class="d-line" d="M436 169H389" marker-end="url(#intern-tip)"/>
</g>
</svg>
<figcaption>how context gets in and out of senior intern (schematic). moving a task in my planner updates the same record the agent reads.</figcaption>
</figure>

the agent needs to know what to do with a detail when it comes up in conversation. so alongside the data there's a set of instructions it can read. if i mention who introduced me to someone, the agent looks them up first and adds the connection to the people map. if i tell it how a prediction played out, i get the final say on whether i was right.

i can open the same records in a browser and correct them. the next time the agent looks someone up, it gets the correction, even if i've switched to a different agent entirely.

there's still a lot i tell other people that i never think to tell my agent. that's why i'm building <a href="/src/messages">consolidated messages</a>.
