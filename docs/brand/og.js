(() => {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const fine = matchMedia("(hover: hover) and (pointer: fine)").matches;
  const root = document.documentElement;
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const base = document.currentScript.src.replace(/og\.js(\?.*)?$/, "");
  const rnd = (a, b) => a + Math.random() * (b - a);
  root.classList.add("js");

  // scroll reveal
  const items = $$(".og-reveal");
  if (reduce || !("IntersectionObserver" in window)) items.forEach((el) => el.classList.add("is-in"));
  else {
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("is-in"); io.unobserve(e.target); } }), { rootMargin: "0px 0px -8% 0px" });
    items.forEach((el) => io.observe(el));
  }

  // Narration starts at the beginning when the viewer opts in.
  $$(".og-demo").forEach((demo) => {
    const video = demo.querySelector("video");
    const button = demo.querySelector(".og-sound");
    if (!video || !button) return;
    if (reduce) { video.autoplay = false; video.pause(); }
    const sync = () => {
      const audible = !video.muted && video.volume > 0;
      button.textContent = audible ? "Mute" : "Watch with sound";
      button.classList.toggle("is-audible", audible);
      video.loop = !audible;
    };
    video.addEventListener("volumechange", sync);
    video.addEventListener("ended", () => { video.muted = true; });
    button.addEventListener("click", () => {
      if (!video.muted && video.volume > 0) { video.muted = true; return; }
      video.currentTime = 0;
      if (!video.volume) video.volume = 1;
      video.muted = false;
      video.play().catch(() => { video.muted = true; });
    });
    sync();
    button.hidden = false;
  });

  if (navigator.clipboard?.writeText) $$("pre code").forEach((code) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "og-copy";
    button.textContent = "Copy";
    button.setAttribute("aria-live", "polite");
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        button.textContent = "Copied";
      } catch {
        const range = document.createRange();
        range.selectNodeContents(code);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
        button.textContent = "Selected";
      }
      setTimeout(() => { button.textContent = "Copy"; }, 1500);
    });
    code.after(button);
  });

  // Retain the native cursor on video controls, while selecting text and
  // until all three sprite states have loaded. The tip is at (24,54) / 144.
  if (fine && !reduce) {
    const cursor = document.createElement("div");
    cursor.className = "og-cursor";
    cursor.hidden = true;
    cursor.setAttribute("aria-hidden", "true");
    const sprites = [["rest", "peek"], ["move", "peek-moving"], ["click", "peek-click"]];
    Promise.all(sprites.map(([state, name]) => {
      const img = new Image();
      img.src = `${base}${name}.png`;
      img.alt = "";
      img.className = state;
      cursor.append(img);
      return img.decode();
    })).then(() => {
      document.body.append(cursor);
      let idle, click;
      const hide = () => {
        root.classList.remove("has-cursor");
        cursor.hidden = true;
      };
      addEventListener("pointermove", (e) => {
        if (e.pointerType !== "mouse" || e.target.closest?.("video, pre, code")) return hide();
        root.classList.add("has-cursor");
        cursor.hidden = false;
        cursor.style.translate = `${e.clientX - 52 * 24 / 144}px ${e.clientY - 52 * 54 / 144}px`;
        if (Math.hypot(e.movementX, e.movementY) > 3) {
          cursor.classList.add("is-moving");
          clearTimeout(idle);
          idle = setTimeout(() => cursor.classList.remove("is-moving"), 90);
        }
      }, { passive: true });
      addEventListener("pointerdown", () => {
        cursor.classList.add("is-down");
        clearTimeout(click);
        click = setTimeout(() => cursor.classList.remove("is-down"), 220);
      }, { passive: true });
      document.addEventListener("mouseleave", hide);
      addEventListener("blur", hide);
    }).catch(() => {}); // The native cursor remains available.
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
