const api = window.VirasatAPI;
const $ = id => document.getElementById(id);
let monumentId = new URLSearchParams(window.location.search).get("id");

const storyButton = $("generateStoryBtn");
const audioButton = $("generateAudioBtn");
const authButton = $("authPromptBtn");
const startButton = $("startTourBtn");
const askButton = $("askQuestionBtn");
const questionForm = $("questionForm");
const questionInput = $("questionText");
const questionHistory = $("questionHistory");
const questionError = $("questionError");
const questionProgress = $("questionProgress");
const audioError = $("audioError");
const audioPlayer = $("nativeAudioPlayer");
const playerControls = $("playerControls");
const seekBar = $("seekBar");
const wordElements = [];
const lineElements = [];

let audioUrl = null;
let tourSession = null;
let monuments = [];
let currentWord = -1;
let currentLine = -1;
let wordTimeline = [];
let storyData = null;
let busy = false;
let asking = false;
let scrubbing = false;

const sessionKey = () => "virasat_tour_session_" + monumentId;

function element(tag, className, value) {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (value !== undefined && value !== null) item.textContent = String(value);
    return item;
}

function safeUrl(value) {
    if (typeof value !== "string") return null;
    try {
        const url = new URL(value);
        if (url.protocol === "https:" || url.protocol === "http:") return url.href;
    } catch {}
    return null;
}

function setStatus(message, ready = false) {
    $("statusText").textContent = message;
    $("statusDot").classList.toggle("is-ready", ready);
}

function requireAuth() {
    authButton.hidden = false;
    setStatus("Sign in needed");
}

function showError(error, area = audioError) {
    const status = error?.status || 0;
    area.hidden = false;
    if (status === 401) {
        area.textContent = "Please sign in to create a tour or ask questions.";
        requireAuth();
    } else if (status === 404 && area === questionError) {
        area.textContent = "Tour questions aren't available from this server yet. Check that the updated backend is deployed.";
    } else if ([502, 503, 504].includes(status)) {
        area.textContent = "The AI service is unavailable right now. Please try again later.";
    } else {
        area.textContent = error?.message || "Something went wrong. Please try again.";
    }
    if (status !== 401) setStatus("Please try again");
}

function setLoader(active, label) {
    busy = active;
    $("loadingOverlay").hidden = !active;
    if (label) $("loadingText").textContent = label;
    storyButton.disabled = active || !monumentId;
    audioButton.disabled = active || !monumentId;
    startButton.disabled = active || !monumentId;
}

function setQuestionBusy(active, label) {
    asking = active;
    questionProgress.hidden = !active;
    if (label) $("questionProgressText").textContent = label;
    askButton.disabled = active;
    questionInput.disabled = active;
    startButton.disabled = active;
}

function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
    const whole = Math.floor(seconds);
    return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

function splitStory(text) {
    const paragraphs = String(text || "").split(/\n\s*\n|\n/).map(part => part.trim()).filter(Boolean);
    const lines = [];
    paragraphs.forEach(paragraph => {
        const sentences = paragraph.match(/[^.!?]+(?:[.!?]+|$)/g) || [paragraph];
        sentences.forEach(sentence => {
            const words = sentence.trim().match(/\S+/g) || [];
            if (words.length) lines.push(words);
        });
    });
    return lines;
}

function wordWeight(word) {
    const clean = word.toLowerCase().replace(/[^a-z]/g, "");
    const syllables = Math.max(1, (clean.match(/[aeiouy]+/g) || []).length);
    const punctuationPause = /[.!?]["')\]]?$/.test(word) ? 0.52 : /[,;:]["')\]]?$/.test(word) ? 0.24 : 0;
    return Math.max(0.38, syllables * 0.36 + clean.length * 0.025) + punctuationPause;
}

function buildWordTimeline(duration) {
    const totalDuration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    const words = wordElements.map(item => item.textContent);
    if (!words.length || !totalDuration) {
        wordTimeline = [];
        return;
    }

    const supplied = storyData?.word_timestamps || storyData?.word_timings || storyData?.alignment?.words;
    if (Array.isArray(supplied) && supplied.length === words.length) {
        wordTimeline = supplied.map((item, index) => ({
            start: Math.max(0, Number(item.start ?? item.start_time ?? item.startTime) || 0),
            end: Math.min(totalDuration, Number(item.end ?? item.end_time ?? item.endTime) || totalDuration),
            line: wordElements[index].dataset.lineIndex,
        }));
        return;
    }

    const weights = words.map(wordWeight);
    const totalWeight = weights.reduce((sum, value) => sum + value, 0);
    let elapsed = 0;
    wordTimeline = weights.map((weight, index) => {
        const start = elapsed;
        elapsed += totalDuration * weight / totalWeight;
        return { start, end: elapsed, line: Number(wordElements[index].dataset.lineIndex) };
    });
}

function renderParagraphs(target, text) {
    target.replaceChildren();
    wordElements.length = 0;
    lineElements.length = 0;
    currentWord = -1;
    currentLine = -1;
    wordTimeline = [];
    splitStory(text).forEach(words => {
        const line = element("p", "story-line");
        lineElements.push(line);
        const lineIndex = lineElements.length - 1;
        words.forEach((word, index) => {
            if (index) line.appendChild(document.createTextNode(" "));
            const span = element("span", "lyric-word", word);
            span.dataset.wordIndex = String(wordElements.length);
            span.dataset.lineIndex = String(lineIndex);
            wordElements.push(span);
            line.appendChild(span);
        });
        target.appendChild(line);
    });
    if (!target.childNodes.length) target.textContent = "No story text was returned.";
}

function renderStory(data) {
    storyData = data;
    $("emptyState").hidden = true;
    $("storyContainer").hidden = false;
    renderParagraphs($("storyContent"), data.story);
    const sources = $("sourcesList");
    sources.replaceChildren();
    if (Array.isArray(data.sources)) {
        data.sources.forEach(source => {
            const item = element("li");
            const label = typeof source === "string" ? source : source?.title || source?.text || "Research source";
            item.appendChild(document.createTextNode(label));
            const url = safeUrl(source?.url);
            if (url) {
                const link = element("a", "", " · Open source ↗");
                link.href = url;
                link.target = "_blank";
                link.rel = "noopener noreferrer";
                item.appendChild(link);
            }
            sources.appendChild(item);
        });
    }
    if (!sources.childNodes.length) sources.appendChild(element("li", "", "Sources will appear with supporting answers when available."));
    $("researchStatus").textContent = data.research_status || "See sources for details";
    $("playerMonumentTitle").textContent = $("monumentTitle").textContent;
    $("readAlongState").textContent = audioUrl ? "Ready to follow" : "Story ready";
    if (Number.isFinite(audioPlayer.duration)) buildWordTimeline(audioPlayer.duration);
    setStatus("Story ready", true);
}

async function ensureStory() {
    if (storyData?.story) return storyData;
    const data = await api.story(monumentId);
    renderStory(data);
    return data;
}

async function generateStory() {
    if (busy || !monumentId) return false;
    audioError.hidden = true;
    setLoader(true, "Finding the story behind this place…");
    try {
        await ensureStory();
        $("readingRoom").scrollIntoView({ behavior: "smooth", block: "start" });
        return true;
    } catch (error) {
        showError(error);
        return false;
    } finally {
        setLoader(false);
    }
}

function updatePlayButtons() {
    const playing = !audioPlayer.paused && !audioPlayer.ended;
    $("playPauseBtn").classList.toggle("is-playing", playing);
    $("playPauseBtn").setAttribute("aria-label", playing ? "Pause narration" : "Play narration");
    $("playPauseBtn").title = playing ? "Pause narration" : "Play narration";
    $("dockPlayPauseBtn").setAttribute("aria-label", playing ? "Pause narration" : "Play narration");
    $("dockPlayPauseBtn").innerHTML = playing
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5.5c0-.55.45-1 1-1h2.5c.55 0 1 .45 1 1v13c0 .55-.45 1-1 1H8c-.55 0-1-.45-1-1v-13ZM13.5 5.5c0-.55.45-1 1-1H17c.55 0 1 .45 1 1v13c0 .55-.45 1-1 1h-2.5c-.55 0-1-.45-1-1v-13Z"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4.8c0-.72.8-1.15 1.4-.76l11 7.2a.92.92 0 0 1 0 1.52l-11 7.2a.92.92 0 0 1-1.4-.76V4.8Z"/></svg>';
    $("dockPlayPauseBtn").title = playing ? "Pause narration" : "Play narration";
    document.body.classList.toggle("has-audio-dock", !$("audioDock").hidden);
}

function updateProgress() {
    const duration = audioPlayer.duration;
    const time = audioPlayer.currentTime || 0;
    $("currentTime").textContent = formatTime(time);
    $("durationTime").textContent = formatTime(duration);
    if (!scrubbing && Number.isFinite(duration) && duration > 0) {
        seekBar.value = String(Math.round(time / duration * 1000));
    }
    $("dockProgressFill").style.width = Number.isFinite(duration) && duration > 0 ? `${time / duration * 100}%` : "0%";
    updateTranscript(time);
}

function updateTranscript(time) {
    if (!wordTimeline.length) return;
    let low = 0;
    let high = wordTimeline.length - 1;
    while (low < high) {
        const mid = Math.ceil((low + high) / 2);
        if (wordTimeline[mid].start <= time) low = mid;
        else high = mid - 1;
    }
    const nextWord = Math.min(low, wordTimeline.length - 1);
    const nextLine = Number(wordTimeline[nextWord].line);
    if (nextWord !== currentWord) {
        if (currentWord >= 0) wordElements[currentWord]?.classList.remove("is-current-word");
        wordElements[nextWord]?.classList.add("is-current-word");
        wordElements.forEach((word, index) => word.classList.toggle("is-spoken", index < nextWord));
        currentWord = nextWord;
    }
    if (nextLine !== currentLine) {
        if (currentLine >= 0) lineElements[currentLine]?.classList.remove("is-active-line");
        lineElements[nextLine]?.classList.add("is-active-line");
        currentLine = nextLine;
    }
    $("readAlongState").textContent = audioPlayer.paused ? "Paused" : "Reading with you";
}

function setPlaybackRate(rate) {
    const value = Number(rate);
    if (![0.8, 1, 1.25, 1.5].includes(value)) return;
    audioPlayer.playbackRate = value;
    $("speedValue").textContent = `${value}×`;
    $("speedMenuBtn").setAttribute("aria-label", `Playback speed ${value}×`);
    $("speedMenu").querySelectorAll("[data-rate]").forEach(button => {
        button.setAttribute("aria-pressed", String(Number(button.dataset.rate) === value));
    });
    closeSpeedMenu();
}

function closeSpeedMenu() {
    $("speedMenu").hidden = true;
    $("speedMenuBtn").setAttribute("aria-expanded", "false");
}

function resetTrack() {
    audioPlayer.pause();
    audioPlayer.removeAttribute("src");
    audioPlayer.load();
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = null;
    storyData = null;
    playerControls.hidden = true;
    $("audioDock").hidden = true;
    $("audioSetupActions").hidden = false;
    $("downloadAudioBtn").removeAttribute("href");
    $("storyContainer").hidden = true;
    $("emptyState").hidden = false;
    $("storyContent").replaceChildren();
    $("sourcesList").replaceChildren();
    $("readAlongState").textContent = "Ready to follow";
    wordElements.length = 0;
    lineElements.length = 0;
    wordTimeline = [];
    currentWord = -1;
    currentLine = -1;
    audioError.hidden = true;
    updatePlayButtons();
}

async function generateAudio() {
    if (busy || !monumentId) return;
    audioError.hidden = true;
    setLoader(true, "Preparing the story behind this place…");
    try {
        await ensureStory();
        setLoader(true, "Creating your audio guide…");
        const response = await api.audio(monumentId);
        const type = response.headers.get("content-type") || "";
        if (!type.includes("audio/") && !type.includes("octet-stream")) throw new Error("The audio service didn't return an MP3.");
        const blob = await response.blob();
        if (!blob.size) throw new Error("The audio file was empty.");
        if (audioUrl) URL.revokeObjectURL(audioUrl);
        audioUrl = URL.createObjectURL(blob);
        audioPlayer.src = audioUrl;
        $("downloadAudioBtn").href = audioUrl;
        $("downloadAudioBtn").download = `virasat-${$("playerMonumentTitle").textContent.toLowerCase().replace(/[^a-z0-9]+/g, "-")}.mp3`;
        playerControls.hidden = false;
        $("audioSetupActions").hidden = true;
        $("audioDock").hidden = false;
        $("dockTitle").textContent = $("playerMonumentTitle").textContent;
        $("dockLocation").textContent = $("monumentIntro").textContent;
        $("dockArtwork").src = $("monumentPhoto").src;
        $("dockArtwork").alt = "";
        $("readAlongState").textContent = "Ready to follow";
        updatePlayButtons();
        setStatus("Audio ready", true);
        audioPlayer.play().catch(() => setStatus("Audio ready · press play", true));
    } catch (error) {
        showError(error);
    } finally {
        setLoader(false);
    }
}

function togglePlayback() {
    if (!audioUrl) return;
    if (audioPlayer.paused) audioPlayer.play().catch(() => setStatus("Press play to start", true));
    else audioPlayer.pause();
}

function seekBy(seconds) {
    if (!Number.isFinite(audioPlayer.duration)) return;
    audioPlayer.currentTime = Math.max(0, Math.min(audioPlayer.duration, audioPlayer.currentTime + seconds));
    updateProgress();
}

function setTrackNavigation() {
    const index = monuments.findIndex(place => String(place.id) === String(monumentId));
    $("previousTrackBtn").disabled = index <= 0;
    $("nextTrackBtn").disabled = index < 0 || index >= monuments.length - 1;
}

async function selectTrack(index) {
    const place = monuments[index];
    if (!place) return;
    resetTrack();
    tourSession = null;
    monumentId = String(place.id);
    const url = new URL(window.location.href);
    url.searchParams.set("id", monumentId);
    window.history.replaceState({}, "", url);
    applyPlace(place);
    setStatus("Preparing the next story…");
    await generateAudio();
}

function applyPlace(place) {
    const name = place.name || place.title || "Your audio guide";
    const location = [place.city, place.location_tag].filter(Boolean).join(" · ") || "Take a closer look at this place.";
    $("monumentTitle").textContent = name;
    $("playerMonumentTitle").textContent = name;
    $("monumentIntro").textContent = location;
    $("playerMonumentMeta").textContent = location;
    $("displayId").textContent = "PLACE " + monumentId;
    const photo = safeUrl(place.cover_image || place.image_url || place.image);
    if (photo) $("monumentPhoto").src = photo;
    $("monumentPhoto").alt = `${name} cover photograph`;
    $("audioPhotoLabel").textContent = String(place.city || "INDIA").toUpperCase();
    $("dockTitle").textContent = name;
    $("dockLocation").textContent = location;
    $("dockArtwork").src = $("monumentPhoto").src;
    setTrackNavigation();
}

async function loadMonument() {
    if (!monumentId || !/^[1-9]\d*$/.test(monumentId)) {
        setStatus("Choose a monument to begin");
        setLoader(false);
        return;
    }
    setLoader(false);
    const results = await Promise.allSettled([api.monument(monumentId), api.monuments()]);
    if (results[0].status === "fulfilled") applyPlace(results[0].value);
    else if (results[0].reason?.status === 404) showError(results[0].reason);
    if (results[1].status === "fulfilled") {
        monuments = results[1].value.filter(place => place && place.id !== undefined && place.id !== null);
        setTrackNavigation();
    }
    if (localStorage.getItem(sessionKey())) startButton.textContent = "Continue your questions";
}

function evidenceList(holder, evidence) {
    if (!Array.isArray(evidence) || !evidence.length) return;
    const panel = element("div", "answer-evidence");
    panel.appendChild(element("div", "kicker", "PASSAGES USED"));
    evidence.forEach(source => {
        const item = element("div", "evidence-item");
        item.appendChild(element("strong", "", source.title || "Reference"));
        if (source.text) item.appendChild(element("p", "", source.text));
        const url = safeUrl(source.url);
        if (url) {
            const anchor = element("a", "", "Read source ↗");
            anchor.href = url;
            anchor.target = "_blank";
            anchor.rel = "noopener noreferrer";
            item.appendChild(anchor);
        }
        panel.appendChild(item);
    });
    holder.appendChild(panel);
}

function renderHistory(history) {
    questionHistory.replaceChildren();
    const items = Array.isArray(history) ? history.slice(-3) : [];
    if (!items.length) {
        questionHistory.appendChild(element("p", "question-welcome", "No questions yet. Ask whatever comes to mind about this place."));
        return;
    }
    items.forEach(answer => {
        const exchange = element("article", "question-exchange");
        exchange.appendChild(element("div", "question-you", answer.question));
        const response = element("div", "question-answer");
        response.appendChild(element("div", "kicker", answer.supported === false ? "NOT ENOUGH INFORMATION" : "FROM YOUR GUIDE"));
        response.appendChild(element("p", "", answer.answer || "No answer returned."));
        if (answer.supported !== false) evidenceList(response, answer.evidence);
        exchange.appendChild(response);
        questionHistory.appendChild(exchange);
    });
}

function renderSession(session) {
    if (!session || !session.session_id) throw new Error("This tour couldn't be opened.");
    tourSession = session;
    localStorage.setItem(sessionKey(), session.session_id);
    if (session.story) renderStory({ story: session.story });
    startButton.hidden = true;
    $("questionArea").hidden = false;
    renderHistory(session.history);
}

async function startSession() {
    if (busy || asking || !monumentId) return;
    questionError.hidden = true;
    setQuestionBusy(true, "Opening your tour questions…");
    try {
        const savedId = localStorage.getItem(sessionKey());
        let session;
        if (savedId) {
            try { session = await api.getSession(savedId); }
            catch (error) {
                if (error.status !== 404) throw error;
                localStorage.removeItem(sessionKey());
            }
        }
        if (!session) {
            $("questionProgressText").textContent = "Setting up the story and references…";
            session = await api.createSession(Number(monumentId));
        }
        renderSession(session);
    } catch (error) {
        showError(error, questionError);
    } finally {
        setQuestionBusy(false);
    }
}

async function askQuestion(event) {
    event.preventDefault();
    const question = questionInput.value.trim();
    if (!question || question.length > 1200 || asking || !tourSession) return;
    questionError.hidden = true;
    const requestId = typeof crypto !== "undefined" && typeof crypto.randomUUID === "function" ? crypto.randomUUID() : undefined;
    setQuestionBusy(true, "Looking for an answer in the available history…");
    try {
        let answer;
        try { answer = await api.askQuestion(tourSession.session_id, question, requestId); }
        catch (error) {
            if (error.status !== 409) throw error;
            const refreshed = await api.getSession(tourSession.session_id);
            tourSession.history = refreshed.history;
            answer = await api.askQuestion(tourSession.session_id, question, requestId);
        }
        tourSession.history = [...(tourSession.history || []), answer].slice(-3);
        questionInput.value = "";
        renderHistory(tourSession.history);
        questionHistory.lastElementChild?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (error) {
        showError(error, questionError);
    } finally {
        setQuestionBusy(false);
    }
}

storyButton.addEventListener("click", generateStory);
audioButton.addEventListener("click", generateAudio);
startButton.addEventListener("click", startSession);
questionForm.addEventListener("submit", askQuestion);
authButton.addEventListener("click", () => window.location.assign("../landing-page/index.html?auth=1"));
$("playPauseBtn").addEventListener("click", togglePlayback);
$("dockPlayPauseBtn").addEventListener("click", togglePlayback);
$("rewindBtn").addEventListener("click", () => seekBy(-10));
$("forwardBtn").addEventListener("click", () => seekBy(10));
$("previousTrackBtn").addEventListener("click", () => {
    if (audioPlayer.currentTime > 3) { audioPlayer.currentTime = 0; return; }
    const index = monuments.findIndex(place => String(place.id) === String(monumentId));
    if (index > 0) selectTrack(index - 1);
});
$("nextTrackBtn").addEventListener("click", () => {
    const index = monuments.findIndex(place => String(place.id) === String(monumentId));
    if (index >= 0 && index < monuments.length - 1) selectTrack(index + 1);
});
seekBar.addEventListener("input", () => {
    scrubbing = true;
    if (Number.isFinite(audioPlayer.duration)) {
        const preview = Number(seekBar.value) / 1000 * audioPlayer.duration;
        $("currentTime").textContent = formatTime(preview);
    }
});
seekBar.addEventListener("change", () => {
    if (Number.isFinite(audioPlayer.duration)) audioPlayer.currentTime = Number(seekBar.value) / 1000 * audioPlayer.duration;
    scrubbing = false;
    updateProgress();
});
$("speedMenuBtn").addEventListener("click", () => {
    const open = $("speedMenu").hidden;
    $("speedMenu").hidden = !open;
    $("speedMenuBtn").setAttribute("aria-expanded", String(open));
});
$("speedMenu").addEventListener("click", event => {
    const option = event.target.closest("[data-rate]");
    if (option) setPlaybackRate(option.dataset.rate);
});
document.addEventListener("click", event => {
    if (!event.target.closest(".speed-picker")) closeSpeedMenu();
});
document.addEventListener("keydown", event => {
    if (event.key === "Escape") closeSpeedMenu();
});
$("dockReadBtn").addEventListener("click", () => {
    $("storyContainer").hidden || $("storyContainer").scrollIntoView({ behavior: "smooth", block: "start" });
    if ($( "storyContainer").hidden) generateStory();
});

audioPlayer.addEventListener("loadedmetadata", () => buildWordTimeline(audioPlayer.duration));
audioPlayer.addEventListener("durationchange", () => buildWordTimeline(audioPlayer.duration));
audioPlayer.addEventListener("timeupdate", updateProgress);
audioPlayer.addEventListener("play", () => { updatePlayButtons(); $("readAlongState").textContent = "Reading with you"; setStatus("Playing your story", true); });
audioPlayer.addEventListener("pause", () => { updatePlayButtons(); if (audioUrl && !audioPlayer.ended) $("readAlongState").textContent = "Paused"; });
audioPlayer.addEventListener("ended", () => { updatePlayButtons(); $("readAlongState").textContent = "Story finished"; setStatus("Story finished", true); });
audioPlayer.addEventListener("error", () => { if (audioUrl) showError(new Error("This audio could not be played. Please create the guide again.")); });
window.addEventListener("beforeunload", () => { if (audioUrl) URL.revokeObjectURL(audioUrl); });

loadMonument();
