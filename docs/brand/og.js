// OGDive pages: interactions after OpenGateway Sticker Dept. (https://og-sticker2-cwut.2rami.dev/, stickers by 건호).
// Arrow cursor with the OG-chan face peeking out of the pointer, drag-and-throw die-cut stickers,
// peel-a-corner, warped big letters that dodge the pointer, looping tape marquees. No dependencies.
(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
  const root = document.documentElement;
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const base = document.currentScript.src.replace(/og\.js(\?.*)?$/, "");
  const FACES = ["hi", "yay", "heart", "ok", "thanks", "key", "laptop", "master", "panic", "cry", "sleepy", "sleep"]
    .map((n) => `${base}stickers/og-${n}-die.png`);
  const rnd = (a, b) => a + Math.random() * (b - a);

  document.body.insertAdjacentHTML("afterbegin", `<div class="og-aurora" aria-hidden="true"><i></i><i></i><i></i></div>`);

  // warped letters: the middle of the line lifts and the ends tilt
  $$("[data-warp]").forEach((line) => {
    const t = line.textContent.trim(), n = [...t].filter((c) => c !== " ").length;
    line.textContent = ""; line.setAttribute("aria-label", t);
    let i = 0;
    for (const c of t) {
      const s = document.createElement("span");
      s.setAttribute("aria-hidden", "true");
      if (c === " ") { s.className = "sp"; line.append(s); continue; }
      s.className = "ch"; s.textContent = c; s.style.setProperty("--i", i++); s.style.setProperty("--n", n);
      line.append(s);
    }
  });

  // marquees: duplicate the track so translateX(-50%) loops seamlessly
  $$(".og-tape__track").forEach((tr) => { tr.innerHTML += tr.innerHTML; });

  // pointer position shared by the letter dodge and the cursor
  let px = -1e4, py = -1e4;
  addEventListener("pointermove", (e) => { px = e.clientX; py = e.clientY; }, { passive: true });

  // big letters near the pointer get pushed and tilt, then settle back
  const letters = $$("[data-dodge] .ch");
  if (letters.length && !reduce && fine) {
    const st = letters.map(() => ({ x: 0, y: 0, r: 0 }));
    const tick = () => {
      const R = innerWidth * 0.14;
      letters.forEach((l, i) => {
        const b = l.getBoundingClientRect(), s = st[i];
        const dx = b.left + b.width / 2 - s.x - px, dy = b.top + b.height / 2 - s.y - py, d = Math.hypot(dx, dy);
        const k = d < R ? (1 - d / R) ** 2 : 0, f = innerWidth * 0.018;
        s.x += ((dx / (d || 1)) * k * f - s.x) * 0.3; s.y += ((dy / (d || 1)) * k * f - s.y) * 0.3; s.r += ((dx > 0 ? 1 : -1) * k * 9 - s.r) * 0.3;
        l.style.translate = `${s.x}px ${s.y}px`; l.style.rotate = `${s.r}deg`;
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // cursor: arrow + OG-chan's face slides out of a slot at the pointer
  const peek = document.createElement("div");
  peek.className = "og-peek"; peek.setAttribute("aria-hidden", "true");
  peek.innerHTML = `<img alt="" src="${FACES[0]}">`;
  document.body.append(peek);
  const face = peek.firstChild;
  let faceIdx = 0, idle = 0;
  const nextFace = () => { faceIdx = (faceIdx + 1) % FACES.length; face.src = FACES[faceIdx]; };
  const placePeek = (x, y) => { peek.style.translate = `${x + 14}px ${y - 108}px`; };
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
      cur.style.translate = `${e.clientX - 6}px ${e.clientY - 4}px`;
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

  // drag & throw: every .og-board gets its stickers; flick to throw, they bounce off the board's edges
  $$(".og-board").forEach((board) => {
    const list = (board.dataset.stickers || "").split(",").filter(Boolean);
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
