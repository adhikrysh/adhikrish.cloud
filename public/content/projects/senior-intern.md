# senior intern

tell one agent what you did at the gym and ask another to plan your next session. unless the second one can see what you told the first, you're the one keeping the training log. senior intern gives my agents a place to read and update the same records i can see and edit myself.

## one workout, two accounts of it

say you did squats this morning. you tell an agent how much you lifted, how many reps you got and how hard the last set felt. your watch knows when you started and what your heart did for the next hour. now you've logged the same workout twice.

<figure class="diagram">
<svg viewBox="0 0 600 184" role="img" aria-label="an agent's lifting log and garmin's measurements meet in one training session">
<defs><marker id="intern-match" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto"><path class="d-arrow" d="M0 0L6 3L0 6Z"/></marker></defs>
<g text-anchor="middle">
<rect class="d-box" x="4" y="5" width="206" height="72" rx="6"/>
<text class="d-t" x="107" y="34">agent</text>
<text class="d-s" x="107" y="54">sets, reps, weight, effort</text>
<rect class="d-box" x="4" y="107" width="206" height="72" rx="6"/>
<text class="d-t" x="107" y="136">garmin</text>
<text class="d-s" x="107" y="156">start, duration, heart rate</text>
<path class="d-line" d="M210 41H244V143H210M244 92H358" marker-end="url(#intern-match)"/>
<text class="d-s" x="301" y="81">match starts</text>
<rect class="d-store" x="362" y="46" width="234" height="92" rx="6"/>
<text class="d-t" x="479" y="82">one training session</text>
<text class="d-s" x="479" y="104">lifts alongside measurements</text>
</g>
</svg>
<figcaption>how the two logs fit together (schematic). either one can arrive first.</figcaption>
</figure>

every hour senior intern pulls activities from garmin. for entries with a start time it pairs the closest starts on the same local day, up to two hours apart. it tries entries with just a date afterwards. so it doesn't matter if the watch calls it strength training and the agent calls it leg day.

there's a tradeoff here. if you trained twice that morning and only told the agent the date, there's no way to tell from the date alone which workout you meant. if you left the watch at home, the lifts still count.

the same hourly job brings in sleep, resting heart rate and the samples behind the graphs. you can look at how your resting heart rate this week compares with your own last three months, then pull up what you did on a particular day.

## what a task is for

the planner lets you work backwards from something you want to do years from now, down to what you're doing this afternoon. the useful bit is going the other way. pick a task on today's calendar. which goal for the week does it move?

say you want to run a marathon. this week you want to get a long run in. you put it down for saturday morning. those are three entries, each with its own timescale. the run points to the week's goal, which points to the marathon. move the run to sunday and the goal stays put. a task can also stand on its own. buying toothpaste doesn't need to serve a life goal.

## a second brain

a training log has a pretty good answer to “how much did i squat last time?” it's a lousy place to keep an explanation of why you changed your program.

brain holds markdown notes. you can link to the explanation from a write-up of an experiment. open the explanation later and a backlink takes you straight to the experiment. rename the note and its old title still works.

there's a small problem with sharing notes with agents. an agent can read a note, spend a few minutes working on it and write straight over a correction you made in the meantime. so it sends back the revision it read along with the edit. if the revision has changed, the server rejects the edit and the agent has to read the note again.

## it started as a google sheet

i kept the idea of a tab per subject. people, predictions and training each have their own fields. the definition of a tab is itself a record in d1, cloudflare's sql database. the server checks each row against that definition. adding a column takes one request and leaves the old rows alone.

<figure class="diagram">
<svg viewBox="0 0 600 176" role="img" aria-label="the browser and agents use the same cloudflare worker to read and write d1">
<defs><marker id="intern-api" markerWidth="7" markerHeight="7" refX="6" refY="3" orient="auto-start-reverse"><path class="d-arrow" d="M0 0L6 3L0 6Z"/></marker></defs>
<g text-anchor="middle">
<rect class="d-box" x="4" y="6" width="136" height="60" rx="6"/>
<text class="d-t" x="72" y="41">browser</text>
<rect class="d-box" x="4" y="110" width="136" height="60" rx="6"/>
<text class="d-t" x="72" y="145">agents</text>
<path class="d-line" d="M144 36H254" marker-start="url(#intern-api)" marker-end="url(#intern-api)"/>
<path class="d-line" d="M144 140H254" marker-start="url(#intern-api)" marker-end="url(#intern-api)"/>
<text class="d-s" x="199" y="25">https</text>
<text class="d-s" x="199" y="129">https</text>
<rect class="d-box" x="258" y="6" width="154" height="164" rx="6"/>
<text class="d-t" x="335" y="68">cloudflare worker</text>
<text class="d-s" x="335" y="89">verify identity</text>
<text class="d-s" x="335" y="107">check writes</text>
<path class="d-line" d="M416 88H480" marker-start="url(#intern-api)" marker-end="url(#intern-api)"/>
<text class="d-s" x="448" y="77">sql</text>
<rect class="d-store" x="484" y="42" width="112" height="92" rx="6"/>
<text class="d-t" x="540" y="83">d1</text>
<text class="d-s" x="540" y="103">shared records</text>
</g>
</svg>
<figcaption>where an edit goes (schematic). cloudflare access sits in front of the worker, which checks the signed identity on each request.</figcaption>
</figure>

when an agent picks up a conversation about squats, it can list the tabs and their fields with `GET /api`, read the logging rules at `GET /api/_docs/training` and fetch the last session from `GET /api/training`. you can switch agents halfway through the week and leave the training log where it is.

the whole thing runs on cloudflare. the <a href="/src/adhikrish-cloud">thinkpad that hosts my files</a> can be down and i can still open the day's plan.
