// OGDive pages: the phone on screen is driven by the agent (finger taps, typed task), OG-chan stickers
// (by 건호, OpenGateway Sticker Dept., https://og-sticker2-cwut.2rami.dev/) can be dragged and thrown,
// QR corners peel, sections rise in on scroll, and a small OG-chan face peeks out of the mouse pointer.
// No dependencies.
(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
  const root = document.documentElement;
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const base = document.currentScript.src.replace(/og\.js(\?.*)?$/, "");
  const FACES = ["hi", "yay", "heart", "ok", "thanks", "key", "laptop", "master", "panic", "cry", "sleepy", "sleep"]
    .map((n) => `${base}stickers/og-${n}-die.png`);
  const rnd = (a, b) => a + Math.random() * (b - a);
  root.classList.add("js");

  // scroll reveal
  const items = $$(".og-reveal");
  if (reduce || !("IntersectionObserver" in window)) items.forEach((el) => el.classList.add("is-in"));
  else {
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("is-in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -8% 0px" });
    items.forEach((el) => io.observe(el));
  }

  // the agent types the task into the phone's field, one phrase after another
  $$("[data-type]").forEach((field) => {
    const lines = field.dataset.type.split("|");
    if (reduce) { field.textContent = lines[0]; return; }
    let li = 0, ci = 0, back = false;
    const tick = () => {
      const t = lines[li];
      if (!back) { ci++; field.textContent = t.slice(0, ci); if (ci >= t.length) { back = true; return setTimeout(tick, 1600); } return setTimeout(tick, rnd(45, 110)); }
      ci--; field.textContent = t.slice(0, ci);
      if (ci <= 0) { back = false; li = (li + 1) % lines.length; return setTimeout(tick, 400); }
      setTimeout(tick, 22);
    };
    tick();
  });

  // the agent's finger moves to an app and taps it
  $$(".og-screen").forEach((screen) => {
    const finger = screen.querySelector(".og-finger"), apps = $$(".og-app", screen);
    if (!finger || !apps.length) return;
    const go = (app) => {
      const s = screen.getBoundingClientRect(), a = app.getBoundingClientRect();
      finger.style.translate = `${a.left - s.left + a.width / 2}px ${a.top - s.top + a.height / 2}px`;
    };
    if (reduce) { go(apps[1]); return; }
    let last = -1;
    const loop = () => {
      let i; do { i = Math.floor(Math.random() * apps.length); } while (i === last && apps.length > 1);
      last = i; go(apps[i]);
      setTimeout(() => {
        finger.classList.remove("is-tap"); void finger.offsetWidth; finger.classList.add("is-tap");
        apps[i].classList.add("is-hit"); setTimeout(() => apps[i].classList.remove("is-hit"), 260);
      }, 760);
      setTimeout(loop, 1900);
    };
    setTimeout(loop, 600);
  });

  // cursor: arrow + OG-chan's face slides out of a small slot at the pointer
  const peek = document.createElement("div");
  peek.className = "og-peek"; peek.setAttribute("aria-hidden", "true");
  peek.innerHTML = `<img alt="" src="${FACES[0]}">`;
  document.body.append(peek);
  const face = peek.firstChild;
  let faceIdx = 0, idle = 0;
  const nextFace = () => { faceIdx = (faceIdx + 1) % FACES.length; face.src = FACES[faceIdx]; };
  // mouse slot is 64x52 sitting just above-right of the arrow; touch keeps the 128x104 face
  const placePeek = (x, y) => { peek.style.translate = fine ? `${x + 10}px ${y - 56}px` : `${x + 14}px ${y - 108}px`; };
  const popOut = (ms) => { peek.classList.add("is-out"); clearTimeout(idle); idle = setTimeout(() => peek.classList.remove("is-out", "is-big"), ms); };
  const live = (t) => !!t?.closest?.("a, button, .og-sticker, .og-peel__grab");
  if (fine) {
    root.classList.add("has-cursor");
    const cur = document.createElement("div");
    cur.className = "og-cursor"; cur.setAttribute("aria-hidden", "true");
    cur.innerHTML = `<svg viewBox="0 0 34 40"><path d="M3 2l26 16-11 2 7 13-5 3-7-13-8 8z"/></svg>`;
    document.body.append(cur);
    let over = false;
    addEventListener("pointermove", (e) => {
      if (e.pointerType !== "mouse") return;
      cur.style.translate = `${e.clientX - 5}px ${e.clientY - 3}px`;
      cur.classList.add("is-on");
      placePeek(e.clientX, e.clientY);
      const o = live(e.target);
      if (o !== over) { over = o; cur.classList.toggle("is-live", o); peek.classList.toggle("is-big", o); }
      popOut(o ? 4000 : 3000);
    }, { passive: true });
    addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse") { nextFace(); popOut(1400); } });
    document.addEventListener("mouseleave", () => { cur.classList.remove("is-on"); peek.classList.remove("is-out"); });
  } else {
    // touch: the face pops up where you tap, then hides again
    addEventListener("pointerdown", (e) => { if (e.pointerType === "mouse") return; placePeek(e.clientX, e.clientY); nextFace(); popOut(1100); }, { passive: true });
  }

  // drag & throw: every .og-board gets its stickers (data-stickers-m on narrow screens); they bounce off the edges
  $$(".og-board").forEach((board) => {
    const narrow = innerWidth < 744;
    const list = ((narrow && board.dataset.stickersM) || board.dataset.stickers || "").split(",").filter(Boolean);
    const bodies = list.map((spec, i) => {
      const [name, x, y, w, r] = spec.split(":");
      const img = new Image();
      img.src = `${base}stickers/${name}.png`; img.alt = ""; img.draggable = false; img.className = "og-sticker";
      img.style.setProperty("--w", `${w}px`);
      board.append(img);
      return { img, fx: +x, fy: +y, x: 0, y: 0, r: +r, vx: 0, vy: 0, vr: 0, held: false, placed: false, z: i };
    });
    let zTop = bodies.length;
    const size = () => {
      const B = board.getBoundingClientRect();
      const scale = B.width < 744 ? 0.62 : 1;
      bodies.forEach((b) => {
        b.img.style.width = `${parseFloat(b.img.style.getPropertyValue("--w")) * scale}px`;
        if (!b.placed) { b.x = B.width * b.fx / 100; b.y = B.height * b.fy / 100; b.placed = true; }
        b.x = Math.min(Math.max(b.x, 0), B.width - 40); b.y = Math.min(Math.max(b.y, 0), B.height - 40);
      });
    };
    const paint = (b) => { b.img.style.transform = `translate(${b.x}px, ${b.y}px) rotate(${b.r}deg)`; b.img.style.zIndex = b.z; };
    size(); bodies.forEach(paint);
    addEventListener("resize", () => { size(); bodies.forEach(paint); });
    bodies.forEach((b) => {
      let ox = 0, oy = 0, lx = 0, ly = 0, lt = 0;
      b.img.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        b.img.setPointerCapture(e.pointerId);
        b.held = true; b.vx = b.vy = 0; b.z = ++zTop; b.img.classList.add("is-held");
        ox = e.clientX - b.x; oy = e.clientY - b.y; lx = e.clientX; ly = e.clientY; lt = performance.now();
        b.r += rnd(-6, 6); paint(b);
      });
      b.img.addEventListener("pointermove", (e) => {
        if (!b.held) return;
        const now = performance.now(), dt = Math.max(8, now - lt);
        b.vx = (e.clientX - lx) / dt * 16; b.vy = (e.clientY - ly) / dt * 16; b.vr = b.vx * 0.4;
        lx = e.clientX; ly = e.clientY; lt = now;
        b.x = e.clientX - ox; b.y = e.clientY - oy; paint(b);
      });
      const drop = () => { if (!b.held) return; b.held = false; b.img.classList.remove("is-held"); if (reduce) { b.vx = b.vy = b.vr = 0; } };
      b.img.addEventListener("pointerup", drop); b.img.addEventListener("pointercancel", drop);
    });
    const step = () => {
      const B = board.getBoundingClientRect();
      bodies.forEach((b) => {
        if (b.held || (Math.abs(b.vx) + Math.abs(b.vy) < 0.05)) return;
        b.x += b.vx; b.y += b.vy; b.r += b.vr;
        b.vx *= 0.94; b.vy *= 0.94; b.vr *= 0.9;
        const w = b.img.offsetWidth, h = b.img.offsetHeight;
        if (b.x < -w * 0.3) { b.x = -w * 0.3; b.vx = Math.abs(b.vx) * 0.6; }
        if (b.x > B.width - w * 0.7) { b.x = B.width - w * 0.7; b.vx = -Math.abs(b.vx) * 0.6; }
        if (b.y < -h * 0.3) { b.y = -h * 0.3; b.vy = Math.abs(b.vy) * 0.6; }
        if (b.y > B.height - h * 0.7) { b.y = B.height - h * 0.7; b.vy = -Math.abs(b.vy) * 0.6; }
        paint(b);
      });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });

  // peel a corner: drag the bottom-right corner up-left, let go and it sticks back down
  $$(".og-peel").forEach((el) => {
    const grab = el.querySelector(".og-peel__grab");
    let on = false;
    const set = (p) => el.style.setProperty("--p", p.toFixed(3));
    grab.addEventListener("pointerdown", (e) => { e.preventDefault(); on = true; grab.setPointerCapture(e.pointerId); el.classList.add("is-peeling"); });
    grab.addEventListener("pointermove", (e) => {
      if (!on) return;
      const b = el.getBoundingClientRect();
      const d = ((b.right - e.clientX) + (b.bottom - e.clientY)) / (b.width + b.height);
      set(Math.min(0.55, Math.max(0.04, d)));
    });
    const up = () => { if (!on) return; on = false; el.classList.remove("is-peeling"); el.style.removeProperty("--p"); };
    grab.addEventListener("pointerup", up); grab.addEventListener("pointercancel", up);
  });
})();
