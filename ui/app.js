/**
 * The console page. No framework and no build step: one module, the DOM, and
 * the JSON the local server gives. Everything that came from a model or from
 * the person is put on the page as text, never as markup.
 */

const STAGES = [
  ["intake", "Check the input", "The idea, the key, ffmpeg and the models"],
  ["script", "Write the script", "Character, setting and the two shots"],
  ["speech", "Record the line", "A take, heard word for word by two of three recognizers"],
  ["keyframes", "Make the keyframes", "One image per shot, judged before any video is paid for"],
  ["shots", "Generate the clips", "The talking clip and the establishing clip"],
  ["assemble", "Assemble the film", "Both shots, the line and the scene sound"],
  ["final-qc", "Check the finished file", "Format, length, loudness and the line once more"],
  ["report", "Write the report", "Everything that happened, in manifest.json"],
];

const GATES = {
  "preflight.environment": "Key, ffmpeg and models",
  "intake.input": "Input rules",
  "script.schema": "Script is valid",
  "script.lint": "Pronunciation lint",
  "speech.text_identity": "Text sent unchanged",
  "speech.verbatim": "Heard word for word",
  "speech.truncation": "Take is not cut off",
  "speech.length": "Fits in 30 seconds",
  "speech.pronunciation": "Pronunciation",
  "keyframe.format": "Image size",
  "keyframe.judge": "Image judged",
  "clip.format": "Clip shape",
  "clip.motion": "Clip moves",
  "clip.duration": "Clip length",
  "clip.lip_activity": "Lips move",
  "sound.no_speech": "No words in the scene sound",
  "final.format": "File format",
  "final.duration": "8 to 30 seconds",
  "final.loudness": "Loudness",
  "final.verbatim": "The line, word for word",
  "final.speech_interval": "Speech inside its shot",
};

const STATUS = {
  running: ["In progress", "is-live"],
  passed: ["Passed", "is-ok"],
  failed: ["Stopped at a check", "is-bad"],
  invalid_input: ["Rejected", "is-warn"],
  budget_exceeded: ["Cost cap reached", "is-warn"],
  interrupted: ["Interrupted", "is-warn"],
};

const EXAMPLES = [
  [
    "A line of your own",
    'A lighthouse keeper warns a late sailor over the radio. She says "Meet me at the old lighthouse before midnight"',
  ],
  [
    "Let it write the line",
    "A detective searches a rainy alley at night for a stolen necklace and then finds it in her own coat pocket.",
  ],
  [
    "A crowded place",
    'An exhausted waitress in a noisy cafe stops at a table during the morning rush. She says "We ran out of oat milk an hour ago, so today you are getting the real thing"',
  ],
];

const QUOTED = [/"([^"]*)"/g, /“([^”]*)”/g, /«([^»]*)»/g];

const main = document.getElementById("main");
const toast = document.getElementById("toast");
let timer = null;
let appState = { keyPresent: false, implementation: false, job: null };

/** Builds an element. Children that are strings become text nodes. */
function h(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === false || value === null || value === undefined) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, "");
    else node.setAttribute(key, String(value));
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

async function get(path) {
  const response = await fetch(path, { cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
  return data;
}

async function post(path, body = {}) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "content-type": "application/json", "x-idea-to-video": "console" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? `The server answered ${response.status}.`);
  return data;
}

/** Puts a page on screen. Parts that are absent (null, false) are left out. */
function show(...parts) {
  main.replaceChildren(
    ...parts.flat().filter((part) => part !== null && part !== undefined && part !== false),
  );
}

function say(message) {
  toast.textContent = message;
  window.setTimeout(() => {
    if (toast.textContent === message) toast.textContent = "";
  }, 6000);
}

function every(ms, task) {
  window.clearInterval(timer);
  timer = window.setInterval(() => {
    task().catch(() => {});
  }, ms);
}

const usd = (value) => (typeof value === "number" ? `${value.toFixed(2)} USD` : "–");
const seconds = (value) => (typeof value === "number" ? `${value.toFixed(1)} s` : "–");

function pill(status) {
  const [label, tone] = STATUS[status] ?? [status, ""];
  return h("span", { class: `pill ${tone}` }, label);
}

function banner(tone, title, ...body) {
  return h("div", { class: `banner is-${tone}`, role: tone === "bad" ? "alert" : null }, [
    h("div", {}, h("strong", {}, title), ...body),
  ]);
}

function words(text) {
  return text.split(/\s+/).filter((token) => /[\p{L}\p{N}]/u.test(token)).length;
}

/** What the input rules will make of the idea, said before anything is paid for. */
function readIdea(text) {
  const lines = QUOTED.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => match[1]));
  if (text.trim() === "") return { ok: false, tone: "", message: "" };
  if (text.length > 600) {
    return { ok: false, tone: "is-error", message: "The idea is longer than 600 characters." };
  }
  if (lines.length > 1) {
    return {
      ok: false,
      tone: "is-error",
      message: `There are ${lines.length} quoted lines. Quote exactly one, or none.`,
    };
  }
  if (lines.length === 1) {
    const count = words(lines[0]);
    if (count === 0) return { ok: false, tone: "is-error", message: "The quoted line is empty." };
    if (count > 45) {
      return {
        ok: false,
        tone: "is-error",
        message: `The quoted line has ${count} words. At most 45 fit in 30 seconds.`,
      };
    }
    return { ok: true, tone: "", line: lines[0], count };
  }
  return { ok: true, tone: "", line: null };
}

function runCard(run) {
  const thumb = run.thumb
    ? { style: `background-image: url("/media/${run.id}/${run.thumb}")` }
    : {};
  return h("a", { class: "card", href: `#/runs/${run.id}` }, [
    h("div", { class: "thumb", ...thumb, role: "img", "aria-label": "" }),
    h("div", { class: "card-body" }, [
      pill(run.status),
      run.sample ? h("span", { class: "faint" }, "  sample") : null,
      h("p", { class: "card-idea" }, run.idea),
      h(
        "p",
        { class: "faint" },
        [seconds(run.durationSec), usd(run.costUsd)].filter((part) => part !== "–").join(" · "),
      ),
    ]),
  ]);
}

function runList(runs, emptyText) {
  if (runs.length === 0) return h("div", { class: "empty" }, emptyText);
  return h("div", { class: "cards" }, runs.map(runCard));
}

// ---------------------------------------------------------------- Create

async function createView() {
  const [{ runs }] = await Promise.all([get("/api/runs"), refreshState()]);
  const idea = h("textarea", {
    id: "idea",
    maxlength: 700,
    placeholder:
      'A lighthouse keeper warns a late sailor over the radio. She says "Meet me at the old lighthouse before midnight"',
    "aria-describedby": "idea-hint",
  });
  const hint = h("span", { id: "idea-hint", class: "hint" });
  const count = h("span", { class: "faint", "aria-live": "off" }, "0 / 600");
  const cap = h("input", {
    id: "cap",
    type: "number",
    min: "0.5",
    max: "5",
    step: "0.5",
    value: "1.5",
  });
  const final = h("input", { type: "checkbox", id: "final" });
  const sound = h("input", { type: "checkbox", id: "sound", checked: true });
  const fresh = h("input", { type: "checkbox", id: "fresh" });
  const submit = h("button", { class: "btn btn-primary", type: "submit" }, "Generate video");
  const busy = appState.job?.active === true;
  const blocked = !appState.keyPresent || !appState.implementation || busy;

  const update = () => {
    const read = readIdea(idea.value);
    count.textContent = `${idea.value.length} / 600`;
    hint.className = `hint ${read.tone}`;
    hint.replaceChildren();
    if (read.message) hint.append(read.message);
    else if (read.ok && read.line !== null) {
      hint.append("The line, word for word: ", h("q", {}, read.line), ` (${read.count} words)`);
    } else if (read.ok) {
      hint.append("No quoted line: the script step will write one.");
    } else {
      hint.append('Put the line in "quotes" to have it spoken exactly as written.');
    }
    submit.disabled = blocked || !read.ok;
  };
  idea.addEventListener("input", update);

  const form = h(
    "form",
    {
      class: "composer",
      onsubmit: async (event) => {
        event.preventDefault();
        submit.disabled = true;
        submit.textContent = "Starting…";
        try {
          await post("/api/runs", {
            idea: idea.value,
            maxCostUsd: Number(cap.value),
            quality: final.checked ? "final" : "draft",
            sound: sound.checked,
            fresh: fresh.checked,
          });
          await followNewRun();
        } catch (error) {
          say(error.message);
          submit.textContent = "Generate video";
          update();
        }
      },
    },
    [
      h("label", { for: "idea" }, "The idea"),
      idea,
      h("div", { class: "under-field" }, hint, count),
      h(
        "div",
        { class: "examples", role: "group", "aria-label": "Examples" },
        EXAMPLES.map(([label, text]) =>
          h(
            "button",
            {
              class: "chip",
              type: "button",
              onclick: () => {
                idea.value = text;
                update();
                idea.focus();
              },
            },
            label,
          ),
        ),
      ),
      h("details", { class: "options" }, [
        h("summary", {}, "Options"),
        h("div", { class: "option-grid" }, [
          h("div", {}, [
            h("label", { for: "cap" }, "Cost cap, USD"),
            cap,
            h("p", { class: "faint" }, "The run stops before a call that would take it over."),
          ]),
          h("fieldset", {}, [
            h("legend", {}, "Film"),
            h("label", { class: "check" }, sound, "Scene sound under the film"),
            h("label", { class: "check" }, final, "Final quality (720p clips, costs more)"),
          ]),
          h("fieldset", {}, [
            h("legend", {}, "Cache"),
            h("label", { class: "check" }, fresh, "Ignore the cache and pay for every call again"),
            h(
              "p",
              { class: "faint" },
              "Without this, the same idea replays its earlier run for free.",
            ),
          ]),
        ]),
      ]),
      h("div", { class: "actions" }, [
        submit,
        h("span", { class: "hint" }, "About 0.50 USD and four to five minutes."),
      ]),
    ],
  );

  const notices = [];
  if (!appState.implementation) {
    notices.push(
      banner(
        "warn",
        "The pipeline is not on this branch.",
        h(
          "p",
          {},
          "Samples and past runs can be viewed. To make videos, check out the branch with the implementation.",
        ),
      ),
    );
  } else if (!appState.keyPresent) {
    notices.push(
      banner(
        "info",
        "No API key on this machine.",
        h(
          "p",
          {},
          "Samples and past runs below work without one. To make a new video, put OPENROUTER_API_KEY in .env and start the console again.",
        ),
      ),
    );
  }
  if (busy && appState.job.runId) {
    notices.push(
      banner(
        "info",
        "A run is in progress.",
        h(
          "p",
          {},
          h("a", { href: `#/runs/${appState.job.runId}` }, "Watch it"),
          ". One run at a time.",
        ),
      ),
    );
  }

  const samples = runs.filter((run) => run.sample);
  const own = runs.filter((run) => !run.sample).slice(0, 6);
  show(
    h("h1", {}, "Turn an idea into a video"),
    h(
      "p",
      { class: "lede" },
      "One to three sentences in, a vertical video of 8 to 30 seconds out, in which a character says one line on camera, word for word.",
    ),
    ...notices,
    form,
    h("h2", {}, "Samples"),
    runList(samples, "No samples in this checkout."),
    h("h2", {}, "Recent runs"),
    runList(own, "No runs yet. Write an idea above and generate the first one."),
  );
  update();
}

/** Waits for the new run's directory to appear, then opens the run. */
async function followNewRun() {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await new Promise((done) => window.setTimeout(done, 500));
    const { job } = await get("/api/state");
    if (job?.runId) {
      location.hash = `#/runs/${job.runId}`;
      return;
    }
    if (job && !job.active) {
      throw new Error(
        job.output.trim().split("\n")[0] || "The command ended without starting a run.",
      );
    }
  }
  throw new Error("The run did not start within 30 seconds.");
}

async function refreshState() {
  appState = await get("/api/state");
  return appState;
}

// ------------------------------------------------------------------- Run

/** Folds the event log into what each stage did, live or after the fact. */
function fold(events) {
  const stages = new Map(
    STAGES.map(([name]) => [name, { state: "pending", attempts: 0, gates: [], ms: 0, notes: [] }]),
  );
  const costs = [];
  let spent = 0;
  let firstAt = null;
  let lastAt = null;
  let ended = false;
  for (const event of events) {
    firstAt ??= event.ts;
    lastAt = event.ts;
    const stage = stages.get(event.stage ?? event.result?.stage);
    if (event.type === "stage_start" && stage) {
      // A resumed run enters a stage again: what it did before stays on record.
      stage.state = "active";
    } else if (event.type === "stage_end" && stage) {
      stage.state = event.ok ? "done" : "failed";
      stage.ms += event.durationMs ?? 0;
    } else if (event.type === "attempt" && stage) {
      stage.attempts += 1;
    } else if (event.type === "gate" && stage) {
      stage.gates.push(event.result);
    } else if (event.type === "error" && stage) {
      stage.notes.push(event.message);
    } else if (event.type === "cost") {
      costs.push(event.entry);
      spent += event.entry.usd;
    } else if (event.type === "run_end") {
      ended = true;
    } else if (event.type === "run_start") {
      ended = false;
    }
  }
  return { stages, costs, spent, firstAt, lastAt, ended };
}

function stageList(folded, live) {
  return h(
    "ol",
    { class: "stages" },
    STAGES.map(([name, title, what]) => {
      const stage = folded.stages.get(name);
      const state = stage.state === "active" && !live ? "failed" : stage.state;
      const mark = state === "done" ? "✓" : state === "failed" ? "!" : "";
      const meta = [];
      if (stage.attempts > 1) meta.push(`${stage.attempts} attempts`);
      if (stage.ms > 0) meta.push(`${(stage.ms / 1000).toFixed(1)} s`);
      return h("li", { class: `stage is-${state}` }, [
        h("span", { class: "dot", "aria-hidden": "true" }, mark),
        h("div", {}, [
          h("div", { class: "stage-title" }, [
            h("h3", {}, title),
            h("span", { class: "stage-meta" }, meta.join(" · ")),
          ]),
          state === "pending" || stage.gates.length === 0
            ? h("div", { class: "faint" }, what)
            : null,
          h(
            "ul",
            { class: "gates" },
            stage.gates.map((gate) =>
              h("li", { class: "gate" }, [
                h("span", { class: `verdict is-${gate.verdict}` }, gate.verdict),
                h("span", {}, [
                  h(
                    "span",
                    { class: "gate-name" },
                    GATES[gate.gate] ?? gate.gate,
                    gate.shotId ? ` (${gate.shotId})` : "",
                    gate.attempt > 1 ? `, attempt ${gate.attempt}` : "",
                  ),
                  h("span", { class: "gate-details" }, gate.details),
                ]),
              ]),
            ),
          ),
        ]),
      ]);
    }),
  );
}

function mediaLabel(path) {
  const name = path.split("/").pop();
  if (path.startsWith("keyframes/"))
    return name.startsWith("dialogue") ? "Dialogue keyframe" : "Establishing keyframe";
  if (path.startsWith("clips/"))
    return name.startsWith("dialogue") ? "Talking clip" : "Establishing clip";
  if (name.endsWith(".padded.wav")) return "The take with lead-in and tail";
  if (path.startsWith("speech/")) return `Take as recorded (${name})`;
  if (name === "bed.wav") return "Scene sound under the film";
  if (name === "scene.wav") return "Scene sound as the model made it";
  return name;
}

function artifacts(run) {
  const url = (path) => `/media/${run.id}/${path}`;
  const images = run.files.filter((path) => path.startsWith("keyframes/"));
  const clips = run.files.filter((path) => path.startsWith("clips/") && path.endsWith(".mp4"));
  const sheets = run.files.filter((path) => path.startsWith("clips/") && path.endsWith(".png"));
  const audio = run.files.filter(
    (path) =>
      (path.startsWith("speech/") || path === "sound/bed.wav" || path === "sound/scene.wav") &&
      /\.(mp3|wav)$/.test(path),
  );
  if (images.length + clips.length + audio.length === 0) return [];
  return [
    h("h2", {}, "What it was built from"),
    h("div", { class: "gallery" }, [
      ...images.map((path) =>
        h("figure", { class: "shot" }, [
          h("img", { src: url(path), alt: mediaLabel(path), loading: "lazy" }),
          h("figcaption", {}, mediaLabel(path)),
        ]),
      ),
      ...clips.map((path) =>
        h("figure", { class: "shot" }, [
          h("video", { src: url(path), controls: true, preload: "metadata", playsinline: true }),
          h("figcaption", {}, mediaLabel(path)),
        ]),
      ),
    ]),
    audio.length > 0
      ? h(
          "div",
          { class: "audio-list", style: "margin-top: 24px" },
          audio.map((path) =>
            h("div", { class: "audio-row" }, [
              h("span", { class: "hint" }, mediaLabel(path)),
              h("audio", { src: url(path), controls: true, preload: "none" }),
            ]),
          ),
        )
      : null,
    sheets.length > 0
      ? h("details", { class: "options" }, [
          h("summary", {}, `Frames the lip judge saw (${sheets.length})`),
          h(
            "div",
            { class: "gallery", style: "margin-top: 16px" },
            sheets.map((path) =>
              h(
                "figure",
                { class: "sheet" },
                h("img", {
                  src: url(path),
                  alt: "Frames sampled while the line is spoken",
                  loading: "lazy",
                  style: "aspect-ratio: auto",
                }),
              ),
            ),
          ),
        ])
      : null,
  ];
}

function costTable(folded) {
  if (folded.costs.length === 0) return [];
  const byModel = new Map();
  for (const entry of folded.costs) {
    const key = `${entry.stage}|${entry.model}`;
    const row = byModel.get(key) ?? { stage: entry.stage, model: entry.model, calls: 0, usd: 0 };
    row.calls += 1;
    row.usd += entry.usd;
    byModel.set(key, row);
  }
  return [
    h("h2", {}, "What it cost"),
    h(
      "div",
      { class: "table-wrap" },
      h("table", {}, [
        h(
          "thead",
          {},
          h("tr", {}, [
            h("th", {}, "Stage"),
            h("th", {}, "Model"),
            h("th", { class: "num" }, "Calls"),
            h("th", { class: "num" }, "USD"),
          ]),
        ),
        h(
          "tbody",
          {},
          [...byModel.values()].map((row) =>
            h("tr", {}, [
              h("td", {}, row.stage),
              h("td", { class: "mono" }, row.model),
              h("td", { class: "num" }, row.calls),
              h("td", { class: "num" }, row.usd.toFixed(4)),
            ]),
          ),
          h("tr", {}, [
            h("td", { colspan: 3 }, h("strong", {}, "Total")),
            h("td", { class: "num" }, h("strong", {}, folded.spent.toFixed(4))),
          ]),
        ),
      ]),
    ),
  ];
}

async function runView(id) {
  let events = [];
  let videoShown = false;

  const draw = async () => {
    const run = await get(`/api/runs/${id}?after=${events.length}`);
    events = events.concat(run.events);
    const folded = fold(events);
    const live = run.status === "running";
    const done = STAGES.filter(([name]) => folded.stages.get(name).state === "done").length;
    const activeStage = STAGES.find(([name]) => folded.stages.get(name).state === "active");
    const failure = run.manifest?.failure ?? null;
    const cap = run.input?.options?.maxCostUsd;
    const elapsed =
      folded.firstAt && folded.lastAt
        ? (new Date(live ? Date.now() : folded.lastAt) - new Date(folded.firstAt)) / 1000
        : null;

    // The player is built once: rebuilding it on every poll would stop playback.
    let screen = main.querySelector(".phone");
    if (!(videoShown && run.hasVideo && screen)) {
      screen = h(
        "div",
        { class: "phone" },
        run.hasVideo && !live
          ? h("video", {
              src: `/media/${id}/final.mp4`,
              controls: true,
              playsinline: true,
              preload: "metadata",
            })
          : h("div", { class: "phone-wait" }, [
              live ? h("div", { class: "spinner", "aria-hidden": "true" }) : null,
              h("div", {}, live ? (activeStage?.[1] ?? "Starting") : "No video was made"),
              live
                ? h(
                    "div",
                    { class: "faint" },
                    `Step ${Math.min(done + 1, STAGES.length)} of ${STAGES.length}`,
                  )
                : null,
            ]),
      );
      videoShown = run.hasVideo && !live;
    }

    const canResume =
      !run.sample &&
      !live &&
      appState.keyPresent &&
      ["failed", "budget_exceeded", "interrupted"].includes(run.status);
    const resumeCap = h("input", {
      type: "number",
      min: "0.5",
      max: "5",
      step: "0.5",
      value: String(Math.min(5, (cap ?? 1.5) * 2)),
      "aria-label": "New cost cap in USD",
    });
    const actions = h("div", { class: "side-actions" }, [
      live
        ? h(
            "button",
            {
              class: "btn btn-danger",
              type: "button",
              onclick: async () => {
                await post("/api/job/stop");
                say("Stopping. The run can be resumed from where it was.");
              },
            },
            "Stop the run",
          )
        : null,
      canResume
        ? h(
            "button",
            {
              class: "btn btn-primary",
              type: "button",
              onclick: async () => {
                try {
                  await post(
                    `/api/runs/${id}/resume`,
                    run.status === "budget_exceeded" ? { maxCostUsd: Number(resumeCap.value) } : {},
                  );
                  say("Resuming: finished stages are kept, the stage that stopped runs again.");
                  await refreshState();
                  await draw();
                  every(1500, draw);
                } catch (error) {
                  say(error.message);
                }
              },
            },
            "Resume the run",
          )
        : null,
      run.hasVideo && !live
        ? h(
            "a",
            { class: "btn btn-secondary", href: `/media/${id}/final.mp4`, download: `${id}.mp4` },
            "Download",
          )
        : null,
    ]);

    const line = run.line
      ? h("div", { class: "line-box" }, [
          h("blockquote", {}, run.line),
          h(
            "span",
            { class: "faint" },
            run.lineSource === "quoted"
              ? "Given in the idea. It is never passed through a model."
              : "Written by the script step, then frozen.",
          ),
        ])
      : null;

    const failurePanel = failure
      ? banner(
          run.status === "budget_exceeded" ? "warn" : "bad",
          run.status === "budget_exceeded"
            ? "The cost cap stopped the run."
            : run.status === "invalid_input"
              ? "The input was rejected."
              : "The run stopped at a check.",
          h("p", {}, failure.message),
          canResume && run.status === "budget_exceeded"
            ? h("p", {}, h("label", { class: "faint" }, "New cap, USD ", resumeCap))
            : null,
          h(
            "p",
            { class: "faint" },
            run.status === "failed"
              ? "Resuming gives the stage that stopped a new set of attempts. Nothing already paid for is paid again."
              : run.status === "invalid_input"
                ? "Nothing was paid for. Change the idea and start a new run."
                : "Resuming continues from the call that was stopped.",
          ),
        )
      : run.status === "interrupted"
        ? banner(
            "warn",
            "The run was interrupted.",
            h(
              "p",
              {},
              "It did not finish and left no report. Resuming continues from its last checkpoint.",
            ),
          )
        : null;

    const side = h("div", { class: "stage-side" }, [
      screen,
      live
        ? h(
            "div",
            {
              class: "progress",
              role: "progressbar",
              "aria-valuemin": 0,
              "aria-valuemax": STAGES.length,
              "aria-valuenow": done,
              "aria-label": "Stages finished",
            },
            h("span", { style: `width: ${(done / STAGES.length) * 100}%` }),
          )
        : null,
      h("dl", { class: "facts" }, [
        h("div", {}, h("dt", {}, "Spent"), h("dd", {}, `${folded.spent.toFixed(3)} USD`)),
        h("div", {}, h("dt", {}, "Cost cap"), h("dd", {}, usd(cap))),
        h("div", {}, h("dt", {}, "Film"), h("dd", {}, seconds(run.durationSec))),
        h(
          "div",
          {},
          h("dt", {}, live ? "Running for" : "Took"),
          h("dd", {}, elapsed === null ? "–" : `${Math.round(elapsed)} s`),
        ),
      ]),
      actions,
    ]);

    show(
      h("div", { class: "run-head" }, [
        h("a", { class: "back", href: "#/runs" }, "← All runs"),
        pill(run.status),
        run.sample
          ? h("span", { class: "faint" }, "A sample committed with the repository")
          : h("span", { class: "faint mono" }, id),
      ]),
      h("p", { class: "idea-text" }, run.idea),
      line,
      failurePanel,
      h("div", { class: "run-grid" }, [
        side,
        h("div", {}, [
          h("h2", { style: "margin-top: 0" }, "What happened"),
          stageList(folded, live),
          ...costTable(folded),
        ]),
      ]),
      ...artifacts(run),
    );
    if (!live) {
      window.clearInterval(timer);
    }
    return live;
  };

  await refreshState();
  if (await draw()) every(1500, draw);
}

// ------------------------------------------------------------- Run list

async function runsView() {
  const { runs } = await get("/api/runs");
  show(
    h("h1", {}, "Runs"),
    h(
      "p",
      { class: "lede" },
      "Every run on this machine, newest first, and the samples that come with the repository.",
    ),
    h(
      "div",
      { style: "margin-top: 24px" },
      runList(runs, "No runs yet. Go to Create and generate the first one."),
    ),
  );
}

// -------------------------------------------------------------- Harness

async function harnessView() {
  const data = await get("/api/harness");
  const met = data.criteria.filter((criterion) => criterion.ok).length;
  const minutes = data.sessions.reduce((sum, row) => sum + (row.minutes ?? 0), 0);
  const evaluation = data.evaluation;
  const sections = [
    h("h1", {}, "How it was built"),
    h(
      "p",
      { class: "lede" },
      "A person wrote the contract: the spec, the types, the acceptance criteria as tests. A coding agent wrote the implementation against it in unattended sessions. A runner decided what was done. This is what the runner recorded.",
    ),
  ];
  if (data.criteria.length === 0 && data.sessions.length === 0) {
    sections.push(
      banner(
        "info",
        "The runner's log is not on this branch.",
        h("p", {}, "It lives with the implementation, under harness-log/."),
      ),
    );
  } else {
    sections.push(
      h("div", { class: "kpis" }, [
        h(
          "div",
          { class: "kpi" },
          h("b", {}, `${met} of ${data.criteria.length}`),
          h("span", {}, "acceptance criteria met"),
        ),
        h(
          "div",
          { class: "kpi" },
          h("b", {}, data.sessions.length),
          h("span", {}, "agent and reviewer sessions"),
        ),
        h(
          "div",
          { class: "kpi" },
          h("b", {}, `${Math.round(minutes)} min`),
          h("span", {}, "of unattended work"),
        ),
        h(
          "div",
          { class: "kpi" },
          h("b", {}, String(data.contractTag ?? "–").replace("contract-", "")),
          h("span", {}, "contract version in force"),
        ),
      ]),
      h("h2", {}, "Acceptance criteria"),
      h(
        "ul",
        { class: "criteria" },
        data.criteria.map((criterion) =>
          h(
            "li",
            {},
            h(
              "span",
              {
                class: `mark ${criterion.ok ? "" : "is-bad"}`,
                "aria-label": criterion.ok ? "met" : "not met",
              },
              criterion.ok ? "✓" : "✗",
            ),
            criterion.name,
          ),
        ),
      ),
      h("h2", {}, "Sessions"),
      h(
        "div",
        { class: "table-wrap" },
        h("table", {}, [
          h(
            "thead",
            {},
            h(
              "tr",
              {},
              ["#", "Kind", "Started (UTC)", "Min", "Result", "Criteria", "Commits"].map(
                (title, index) =>
                  h("th", { class: index === 3 || index === 6 ? "num" : null }, title),
              ),
            ),
          ),
          h(
            "tbody",
            {},
            data.sessions.map((row) =>
              h("tr", {}, [
                h("td", {}, row.session),
                h("td", {}, row.kind),
                h(
                  "td",
                  {},
                  String(row.startedAt ?? "")
                    .slice(0, 16)
                    .replace("T", " "),
                ),
                h("td", { class: "num" }, Math.round(row.minutes ?? 0)),
                h("td", {}, row.result),
                h("td", {}, `${row.criteriaBefore} → ${row.criteriaAfter} of ${row.criteriaTotal}`),
                h("td", { class: "num" }, row.commits),
              ]),
            ),
          ),
        ]),
      ),
    );
  }
  if (evaluation?.summary) {
    const summary = evaluation.summary;
    sections.push(
      h("h2", {}, "Live evaluation"),
      h(
        "p",
        { class: "muted" },
        `Real providers, ${String(evaluation.startedAt ?? "").slice(0, 10)}. Each idea run once, with nothing taken from the cache.`,
      ),
      h("div", { class: "kpis" }, [
        h(
          "div",
          { class: "kpi" },
          h("b", {}, `${summary.videosMade} of ${summary.videosExpected}`),
          h("span", {}, "ideas ended in a video"),
        ),
        h(
          "div",
          { class: "kpi" },
          h("b", {}, `${summary.costPerVideoUsd?.toFixed(2)} USD`),
          h("span", {}, "per video"),
        ),
        h(
          "div",
          { class: "kpi" },
          h("b", {}, `${Math.round((summary.wallSecPerVideo ?? 0) / 6) / 10} min`),
          h("span", {}, "per video"),
        ),
        h(
          "div",
          { class: "kpi" },
          h("b", {}, summary.attemptsPerStage?.speech ?? "–"),
          h("span", {}, "speech takes per video"),
        ),
      ]),
      h(
        "div",
        { class: "table-wrap", style: "margin-top: 16px" },
        h("table", {}, [
          h(
            "thead",
            {},
            h("tr", {}, [
              h("th", {}, "Idea"),
              h("th", {}, "The line"),
              h("th", {}, "Result"),
              h("th", { class: "num" }, "USD"),
              h("th", { class: "num" }, "Seconds"),
            ]),
          ),
          h(
            "tbody",
            {},
            (evaluation.results ?? []).map((row) =>
              h("tr", {}, [
                h("td", { class: "mono" }, row.id),
                h("td", {}, row.line ?? ""),
                h("td", {}, pill(row.status)),
                h("td", { class: "num" }, row.costUsd?.toFixed(3)),
                h("td", { class: "num" }, Math.round(row.wallSec ?? 0)),
              ]),
            ),
          ),
        ]),
      ),
    );
  }
  sections.push(
    h("h2", {}, "Where to read more"),
    h("p", { class: "muted" }, [
      h("span", { class: "mono" }, "harness/README.md"),
      " explains the harness and what each contract version was for. ",
      h("span", { class: "mono" }, "harness-log/sessions/"),
      " holds the transcript and the prompt of every session. ",
      h("span", { class: "mono" }, "SPEC.md"),
      " is the contract in full.",
    ]),
  );
  show(...sections);
}

// --------------------------------------------------------------- Router

async function route() {
  window.clearInterval(timer);
  const path = location.hash.replace(/^#/, "") || "/";
  const run = /^\/runs\/([a-z0-9-]+)$/.exec(path);
  const section = run || path === "/runs" ? "runs" : path === "/harness" ? "harness" : "create";
  for (const link of document.querySelectorAll("[data-nav]")) {
    if (link.dataset.nav === section) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  try {
    if (run) await runView(run[1]);
    else if (path === "/runs") await runsView();
    else if (path === "/harness") await harnessView();
    else await createView();
  } catch (error) {
    show(
      banner(
        "bad",
        "This page could not be loaded.",
        h("p", {}, error.message),
        h("p", {}, h("a", { href: "#/" }, "Back to the start")),
      ),
    );
  }
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

window.addEventListener("hashchange", route);
route();
