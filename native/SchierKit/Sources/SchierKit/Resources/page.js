// Made by scripts/app-page.mjs from src/lib/appPage.ts. Not edited by hand.
(function() {
	//#region \0rolldown/runtime.js
	var __defProp = Object.defineProperty;
	var __esmMin = (fn, res, err) => () => {
		if (err) throw err[0];
		try {
			return fn && (res = fn(fn = 0)), res;
		} catch (e) {
			throw err = [e], e;
		}
	};
	var __exportAll = (all, no_symbols) => {
		let target = {};
		for (var name in all) __defProp(target, name, {
			get: all[name],
			enumerable: true
		});
		if (!no_symbols) __defProp(target, Symbol.toStringTag, { value: "Module" });
		return target;
	};
	//#endregion
	//#region src/lib/captions.ts
	function captions(root) {
		root.querySelectorAll("img, video[data-caption], .video-pending").forEach((media) => {
			if (media.closest(".gallery")) return;
			if (media.classList.contains("video-pending")) {
				media.parentNode?.appendChild(media);
				return;
			}
			const text = media instanceof HTMLImageElement ? media.alt : media.dataset.caption ?? "";
			if (!text) return;
			const target = media.parentElement?.tagName === "PICTURE" ? media.parentElement : media;
			if (!target.parentNode || target.parentElement?.tagName === "FIGURE") return;
			const figure = document.createElement("figure");
			const caption = document.createElement("figcaption");
			caption.innerHTML = text;
			target.parentNode.appendChild(figure);
			figure.appendChild(target);
			figure.appendChild(caption);
		});
	}
	//#endregion
	//#region src/lib/gallery.ts
	function stripShape(ratios) {
		const tall = ratios.length ? Math.min(2, Math.max(.75, Math.min(...ratios))) : 4 / 3;
		return {
			tall,
			wide: Math.max(tall, ...ratios)
		};
	}
	var init_gallery = __esmMin((() => {}));
	//#endregion
	//#region src/lib/galleryView.ts
	var galleryView_exports = __exportAll({
		enhanceGalleries: () => enhanceGalleries,
		revealInGallery: () => revealInGallery
	});
	function enhanceGalleries(root) {
		const undo = [...root.querySelectorAll(".gallery")].filter((g) => !g.classList.contains("gallery--live")).map(enhance);
		return () => undo.forEach((u) => u());
	}
	function revealInGallery(media) {
		const item = media.closest(".gallery__item");
		const track = item?.closest(".gallery__track");
		if (!item || !track) return;
		item.classList.add("gallery__item--near");
		track.scrollTo({
			left: leftOf(track, item),
			behavior: "instant"
		});
	}
	function leftOf(track, item) {
		const from = track.getBoundingClientRect().left + parseFloat(getComputedStyle(track).paddingLeft);
		const left = item.getBoundingClientRect().left - from + track.scrollLeft;
		return Math.max(0, Math.min(left, track.scrollWidth - track.clientWidth));
	}
	function shape(gallery, items) {
		const unknown = items.filter((item) => !item.style.getPropertyValue("--ar"));
		for (const item of unknown) {
			const media = item.querySelector("img, video");
			const natural = media instanceof HTMLImageElement ? [media.naturalWidth, media.naturalHeight] : media instanceof HTMLVideoElement ? [media.videoWidth, media.videoHeight] : [];
			const width = Number(media?.getAttribute("width")) || natural[0];
			const height = Number(media?.getAttribute("height")) || natural[1];
			if (width && height) item.style.setProperty("--ar", (width / height).toFixed(4));
		}
		if (!unknown.length) return false;
		const { tall, wide } = stripShape(items.flatMap((item) => parseFloat(item.style.getPropertyValue("--ar")) || []));
		gallery.style.setProperty("--gallery-ar", tall.toFixed(4));
		gallery.style.setProperty("--gallery-wide", wide.toFixed(4));
		return true;
	}
	function enhance(gallery) {
		const track = gallery.querySelector(".gallery__track");
		const items = [...gallery.querySelectorAll(".gallery__item")];
		if (!track || !items.length) return () => {};
		gallery.classList.add("gallery--live");
		const gone = new AbortController();
		const on = { signal: gone.signal };
		let index = 0;
		let inView = false;
		let aim = null;
		const arrow = (name, label) => {
			const button = document.createElement("button");
			button.type = "button";
			button.className = `gallery__${name}`;
			button.setAttribute("aria-label", label);
			return button;
		};
		const prev = arrow("prev", "Previous");
		const next = arrow("next", "Next");
		const said = document.createElement("span");
		said.className = "gallery__said";
		said.setAttribute("aria-live", "polite");
		if (items.length > 1) gallery.append(prev, next, said);
		const warm = () => {
			items[index]?.classList.add("gallery__item--near");
			if (!inView) return;
			const { left, right } = track.getBoundingClientRect();
			items.forEach((item, i) => {
				const box = item.getBoundingClientRect();
				if (Math.abs(i - index) > 1 && (box.right <= left || box.left >= right)) return;
				item.classList.add("gallery__item--near");
				const img = item.querySelector("img");
				if (img && img.loading === "lazy") img.loading = "eager";
			});
		};
		const at = () => {
			const far = items.map((item) => Math.abs(leftOf(track, item) - track.scrollLeft));
			return far.indexOf(Math.min(...far));
		};
		const update = () => {
			index = at();
			const now = aim ?? index;
			const focused = document.activeElement;
			prev.disabled = now === 0;
			next.disabled = now === items.length - 1;
			if (focused === prev && prev.disabled) next.focus({ preventScroll: true });
			if (focused === next && next.disabled) prev.focus({ preventScroll: true });
			warm();
		};
		const go = (i) => {
			aim = Math.max(0, Math.min(items.length - 1, i));
			said.textContent = `${aim + 1} of ${items.length}`;
			track.scrollTo({
				left: leftOf(track, items[aim]),
				behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth"
			});
			rest();
			update();
		};
		let resting = 0;
		const rest = () => {
			clearTimeout(resting);
			resting = window.setTimeout(() => {
				aim = null;
				update();
			}, 200);
		};
		let frame = 0;
		const onScroll = () => {
			rest();
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(update);
		};
		const onKey = (e) => {
			if (e.key !== "ArrowLeft" && e.key !== "ArrowRight" || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
			if (e.target.closest("video")) return;
			e.preventDefault();
			go((aim ?? index) + (e.key === "ArrowLeft" ? -1 : 1));
			const photo = items[aim ?? index]?.querySelector("img[tabindex]");
			if (photo && e.target.matches("img")) photo.focus({ preventScroll: true });
		};
		track.addEventListener("scroll", onScroll, {
			...on,
			passive: true
		});
		for (const own of ["touchstart", "wheel"]) track.addEventListener(own, () => aim = null, {
			...on,
			passive: true
		});
		track.addEventListener("keydown", onKey, on);
		prev.addEventListener("click", () => go((aim ?? index) - 1), on);
		next.addEventListener("click", () => go((aim ?? index) + 1), on);
		const seen = new IntersectionObserver((entries) => {
			for (const entry of entries) {
				const video = entry.target.querySelector("video");
				if (!video) continue;
				if (entry.intersectionRatio < .5) video.pause();
				else if (video.loop && video.muted && video.autoplay && video.paused) video.play().catch(() => {});
			}
		}, {
			root: track,
			threshold: [
				0,
				.5,
				1
			]
		});
		items.forEach((item) => item.querySelector("video") && seen.observe(item));
		const shown = new IntersectionObserver((entries) => {
			inView = entries.some((e) => e.isIntersecting);
			warm();
		});
		shown.observe(track);
		const stay = () => track.scrollTo({
			left: leftOf(track, items[aim ?? index]),
			behavior: "instant"
		});
		let width = track.clientWidth;
		const sized = new ResizeObserver(() => {
			if (track.clientWidth === width) return;
			width = track.clientWidth;
			stay();
		});
		sized.observe(track);
		if (shape(gallery, items)) for (const item of items) {
			if (item.style.getPropertyValue("--ar")) continue;
			const learned = () => {
				shape(gallery, items);
				stay();
			};
			item.querySelector("img")?.addEventListener("load", learned, on);
			item.querySelector("video")?.addEventListener("loadedmetadata", learned, on);
		}
		update();
		return () => {
			gone.abort();
			seen.disconnect();
			shown.disconnect();
			sized.disconnect();
			clearTimeout(resting);
			cancelAnimationFrame(frame);
			for (const added of [
				prev,
				next,
				said
			]) added.remove();
			gallery.classList.remove("gallery--live");
		};
	}
	var init_galleryView = __esmMin((() => {
		init_gallery();
	}));
	//#endregion
	//#region src/lib/media.ts
	function mediaKey(url) {
		if (!url.startsWith("/media/")) return null;
		const path = url.slice(7).split(/[?#]/)[0];
		let key;
		try {
			key = decodeURIComponent(path);
		} catch {
			return null;
		}
		return key && !key.split("/").some((s) => s === "" || s === "." || s === "..") ? key : null;
	}
	function fallbackFormat(format) {
		if (format === "png" || format === "gif") return "png";
		if (format === "webp") return "webp";
		return "jpg";
	}
	function resizable(info) {
		return !!info && info.kind === "image" && info.status === "ready" && !info.animated && info.format !== "svg" && !!info.width && !!info.height && info.width * info.height <= 5e7;
	}
	function canonicalWidth(width, natural) {
		if (natural >= width) return width;
		return WIDTHS.find((w) => w >= natural) ?? width;
	}
	function srcset(key, width, format) {
		const entries = WIDTHS.filter((w) => w < width).map((w) => `${variantPath(key, w, format)} ${w}w`);
		const holding = WIDTHS.find((w) => w >= width);
		if (holding) entries.push(`${variantPath(key, holding, format)} ${width}w`);
		return entries.join(", ");
	}
	function sizedPath(key, info, width, format) {
		return variantPath(key, canonicalWidth(width, info.width), format);
	}
	var WIDTHS, VARIANTS, encodeKey, mediaPath, VIDEO_EXT, isVideoKey, variantKey, variantPath;
	var init_media = __esmMin((() => {
		WIDTHS = [
			320,
			640,
			960,
			1280,
			1920,
			2560
		];
		VARIANTS = "variants/";
		encodeKey = (key) => key.split("/").map(encodeURIComponent).join("/");
		mediaPath = (key) => `/media/${encodeKey(key)}`;
		VIDEO_EXT = /\.(mp4|m4v|mov|webm)$/i;
		isVideoKey = (key) => VIDEO_EXT.test(key);
		variantKey = (key, width, format) => `${VARIANTS}${key}/${width}.${format}`;
		variantPath = (key, width, format) => mediaPath(variantKey(key, width, format));
	}));
	//#endregion
	//#region src/lib/lightbox.ts
	var lightbox_exports = __exportAll({
		itemFor: () => itemFor,
		itemsFromImages: () => itemsFromImages,
		openLightbox: () => openLightbox
	});
	function openLightbox(items, start, options = {}) {
		current?.close();
		if (!items.length) return () => {};
		let index = Math.max(0, Math.min(start, items.length - 1));
		const was = options.returnFocus === void 0 ? document.activeElement : options.returnFocus || null;
		const root = el("div", "lightbox");
		root.setAttribute("role", "dialog");
		root.setAttribute("aria-modal", "true");
		root.setAttribute("aria-label", "Large view");
		root.tabIndex = -1;
		const track = el("div", "lightbox__track");
		const close = button("lightbox__close", "Close", CLOSE);
		const prev = button("lightbox__prev", "Previous", PREV);
		const next = button("lightbox__next", "Next", NEXT);
		const count = el("div", "lightbox__count");
		count.setAttribute("aria-live", "polite");
		if (items.length < 2) {
			prev.hidden = true;
			next.hidden = true;
			count.hidden = true;
		}
		const slides = items.map((item) => {
			const slide = el("div", "lightbox__slide");
			const figure = el("figure", "lightbox__figure");
			const frame = el("div", "lightbox__frame");
			figure.append(frame);
			if (item.caption) figure.append(el("figcaption", "lightbox__caption", item.caption));
			slide.append(figure);
			track.append(slide);
			return {
				slide,
				frame,
				item,
				filled: false
			};
		});
		const fill = (i) => {
			const s = slides[i];
			if (!s || s.filled) return;
			s.filled = true;
			const { item, frame } = s;
			if (item.width && item.height) frame.style.setProperty("--ar", String(item.width / item.height));
			if (item.kind === "video") {
				if (item.pending) {
					frame.append(el("div", "lightbox__pending", item.pending));
					return;
				}
				const video = el("video", "lightbox__media");
				video.controls = true;
				video.playsInline = true;
				video.preload = "metadata";
				if (item.poster) video.poster = item.poster;
				video.src = item.src;
				if (item.caption) video.setAttribute("aria-label", item.caption);
				frame.append(video);
				return;
			}
			const img = el("img", "lightbox__media");
			img.alt = item.caption ?? "";
			img.decoding = "async";
			const sizes = sizeFor(item);
			if (item.webp) {
				const picture = el("picture", "");
				const source = el("source", "");
				source.type = "image/webp";
				source.srcset = item.webp;
				source.sizes = sizes;
				picture.append(source, img);
				frame.append(picture);
			} else frame.append(img);
			if (item.srcset) {
				img.srcset = item.srcset;
				img.sizes = sizes;
			}
			img.src = item.src;
		};
		let going = false;
		const show = (i, smooth) => {
			index = Math.max(0, Math.min(i, items.length - 1));
			going = smooth;
			for (const j of [
				index,
				index - 1,
				index + 1
			]) fill(j);
			track.scrollTo({
				left: index * track.clientWidth,
				behavior: smooth ? "smooth" : "instant"
			});
			update();
		};
		const update = () => {
			count.textContent = `${index + 1} of ${items.length}`;
			prev.disabled = index === 0;
			next.disabled = index === items.length - 1;
			root.setAttribute("aria-label", items.length > 1 ? `Large view, ${index + 1} of ${items.length}` : "Large view");
			slides.forEach((s, i) => {
				s.slide.setAttribute("aria-hidden", i === index ? "false" : "true");
				if (i !== index) s.frame.querySelector("video")?.pause();
			});
			const caption = slides[index]?.slide.querySelector(".lightbox__caption");
			if (caption && caption.scrollHeight > caption.clientHeight + 1) caption.tabIndex = 0;
		};
		let settle = 0;
		track.addEventListener("scroll", () => {
			cancelAnimationFrame(settle);
			settle = requestAnimationFrame(() => {
				const at = Math.round(track.scrollLeft / Math.max(1, track.clientWidth));
				if (going) going = at !== index;
				else if (at !== index) {
					index = Math.max(0, Math.min(at, items.length - 1));
					for (const j of [
						index,
						index - 1,
						index + 1
					]) fill(j);
					update();
				}
			});
		}, { passive: true });
		for (const own of ["touchstart", "wheel"]) track.addEventListener(own, () => going = false, { passive: true });
		prev.addEventListener("click", () => show(index - 1, true));
		next.addEventListener("click", () => show(index + 1, true));
		close.addEventListener("click", () => finish());
		root.addEventListener("click", (e) => {
			if (e.target.closest(".lightbox__media, .lightbox__caption, .lightbox__pending, button")) return;
			finish();
		});
		root.addEventListener("keydown", (e) => {
			if (e.key === "Escape") {
				e.preventDefault();
				e.stopPropagation();
				finish();
			} else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
				if (e.target.closest("video")) return;
				e.preventDefault();
				show(index + (e.key === "ArrowLeft" ? -1 : 1), true);
			} else if (e.key === "Tab") {
				const stops = [...root.querySelectorAll("button:not([hidden]):not(:disabled), .lightbox__slide[aria-hidden=\"false\"] :is(video, .lightbox__caption[tabindex])")];
				if (!stops.length) return;
				const at = stops.indexOf(document.activeElement);
				e.preventDefault();
				stops[(at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
			}
		});
		let touch = null;
		const figureNow = () => slides[index]?.slide.querySelector(".lightbox__figure");
		root.addEventListener("touchstart", (e) => {
			const zoomed = (window.visualViewport?.scale ?? 1) > 1.01;
			const caption = e.target.closest(".lightbox__caption");
			const reading = !!caption && caption.scrollHeight > caption.clientHeight + 1;
			touch = e.touches.length === 1 && !zoomed && !reading ? {
				x: e.touches[0].clientX,
				y: e.touches[0].clientY,
				down: false,
				off: false
			} : null;
		}, { passive: true });
		root.addEventListener("touchmove", (e) => {
			if (!touch || e.touches.length !== 1) {
				touch = null;
				const f = figureNow();
				if (f) f.style.transform = "";
				return;
			}
			const dx = e.touches[0].clientX - touch.x;
			const dy = e.touches[0].clientY - touch.y;
			if (!touch.down && !touch.off) {
				if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
				if (dy > 0 && dy > Math.abs(dx) * 1.5) touch.down = true;
				else touch.off = true;
			}
			if (!touch.down) return;
			const f = figureNow();
			if (f) f.style.transform = `translateY(${Math.max(0, dy)}px)`;
			root.style.setProperty("--fade", String(Math.max(.3, 1 - dy / 400)));
		}, { passive: true });
		root.addEventListener("touchend", (e) => {
			if (!touch?.down) {
				touch = null;
				return;
			}
			const dy = (e.changedTouches[0]?.clientY ?? touch.y) - touch.y;
			touch = null;
			const f = figureNow();
			if (dy > 90) {
				finish();
				return;
			}
			if (f) f.style.transform = "";
			root.style.removeProperty("--fade");
		});
		root.append(track, close, prev, next, count);
		const html = document.documentElement;
		const overflow = html.style.overflow;
		html.style.overflow = "hidden";
		document.body.append(root);
		show(index, false);
		close.focus({
			preventScroll: true,
			focusVisible: false
		});
		const onResize = () => track.scrollTo({
			left: index * track.clientWidth,
			behavior: "instant"
		});
		window.addEventListener("resize", onResize);
		let done = false;
		function finish() {
			if (done) return;
			done = true;
			window.removeEventListener("resize", onResize);
			root.querySelectorAll("video").forEach((v) => v.pause());
			root.remove();
			html.style.overflow = overflow;
			if (current === handle) current = null;
			if (was?.isConnected) was.focus({ preventScroll: true });
			options.onClose?.(index);
		}
		const handle = { close: finish };
		current = handle;
		return finish;
	}
	function sizeFor(item) {
		const ar = item.width && item.height ? item.width / item.height : 0;
		const width = ar ? Math.min(window.innerWidth, window.innerHeight * ar) : window.innerWidth;
		return `${Math.max(1, Math.ceil(width))}px`;
	}
	function el(tag, className, text) {
		const node = document.createElement(tag);
		if (className) node.className = className;
		if (text !== void 0) node.textContent = text;
		return node;
	}
	function button(className, label, path) {
		const b = el("button", className);
		b.type = "button";
		b.setAttribute("aria-label", label);
		b.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;
		return b;
	}
	function itemFor(url, info, caption) {
		const key = mediaKey(url);
		const size = {
			width: info?.width ?? null,
			height: info?.height ?? null
		};
		if (key && isVideoKey(key)) {
			if (info && info.status !== "ready") {
				const pending = info.status === "failed" ? `The video's conversion failed${info.error ? `: ${info.error}` : ""}` : "The video is still being converted";
				return {
					kind: "video",
					src: mediaPath(key),
					caption,
					pending,
					...size
				};
			}
			const poster = info?.poster && info.width ? sizedPath(info.poster, { width: info.width }, 1280, "jpg") : void 0;
			return {
				kind: "video",
				src: mediaPath(key),
				poster,
				caption,
				...size
			};
		}
		const known = info ?? void 0;
		if (key && resizable(known)) {
			const fallback = fallbackFormat(known.format);
			return {
				kind: "image",
				src: sizedPath(key, known, 1280, fallback),
				webp: fallback === "webp" ? void 0 : srcset(key, known.width, "webp"),
				srcset: srcset(key, known.width, fallback),
				caption,
				...size
			};
		}
		return {
			kind: "image",
			src: key && /^(images|avatar|other)\//.test(key) && !info ? variantPath(key, 1920, "webp") : url,
			caption,
			...size
		};
	}
	function itemsFromImages(images) {
		return images.map((img) => {
			const webp = (img.parentElement?.tagName === "PICTURE" ? img.parentElement : null)?.querySelector("source[type=\"image/webp\"]")?.srcset;
			const srcset = img.getAttribute("srcset") || void 0;
			const width = Number(img.getAttribute("width")) || img.naturalWidth || null;
			const height = Number(img.getAttribute("height")) || img.naturalHeight || null;
			const src = img.getAttribute("src") ?? "";
			const key = !srcset && !webp ? mediaKey(src) : null;
			return {
				kind: "image",
				src: key && /^(images|avatar|other)\//.test(key) ? variantPath(key, 1920, "webp") : img.src,
				webp: webp || void 0,
				srcset,
				width,
				height,
				caption: img.alt || void 0
			};
		});
	}
	var current, CLOSE, PREV, NEXT;
	var init_lightbox = __esmMin((() => {
		init_media();
		current = null;
		CLOSE = "M3.5 3.5l9 9M12.5 3.5l-9 9";
		PREV = "M10 3 5 8l5 5";
		NEXT = "M6 3l5 5-5 5";
	}));
	//#endregion
	//#region src/lib/postPhotos.ts
	var photosIn = (root) => [...root.querySelectorAll("img")].filter((img) => !img.closest("a, button, summary, label, .widget, .thumb"));
	function postPhotos(article) {
		const gone = new AbortController();
		let letGo = null;
		const gallery = article.querySelector(".gallery") ? Promise.resolve().then(() => (init_galleryView(), galleryView_exports)) : null;
		gallery?.then(({ enhanceGalleries }) => {
			if (!gone.signal.aborted) letGo = enhanceGalleries(article);
		}).catch(() => article.querySelectorAll(".gallery__item").forEach((item) => item.classList.add("gallery__item--near")));
		const photos = photosIn(article);
		for (const img of photos) {
			img.tabIndex = 0;
			img.setAttribute("role", "button");
			img.setAttribute("aria-label", img.alt ? `Enlarge photo: ${img.alt}` : "Enlarge photo");
		}
		if (photos.length) article.classList.add("has-large-view");
		const open = async (img, byKey) => {
			const of = img.closest(".gallery");
			const these = of ? photosIn(of) : [img];
			const { itemsFromImages, openLightbox } = await Promise.resolve().then(() => (init_lightbox(), lightbox_exports));
			if (gone.signal.aborted || !img.isConnected) return;
			openLightbox(itemsFromImages(these), these.indexOf(img), {
				returnFocus: false,
				onClose: (index) => {
					const shown = these[index];
					gallery?.then(({ revealInGallery }) => revealInGallery(shown));
					shown.focus({
						preventScroll: true,
						focusVisible: byKey
					});
				}
			});
		};
		let pressed = {
			x: 0,
			y: 0
		};
		const on = { signal: gone.signal };
		const photoOf = (e) => {
			const img = e.target.closest("img");
			return img && photos.includes(img) ? img : null;
		};
		article.addEventListener("pointerdown", (e) => pressed = {
			x: e.clientX,
			y: e.clientY
		}, on);
		article.addEventListener("click", (e) => {
			const img = photoOf(e);
			if (!img || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
			if (e.detail > 0 && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) > 10) return;
			open(img, false);
		}, on);
		article.addEventListener("keydown", (e) => {
			const img = photoOf(e);
			if (!img || e.key !== "Enter" && e.key !== " " || e.metaKey || e.ctrlKey || e.altKey) return;
			e.preventDefault();
			open(img, true);
		}, on);
		return () => {
			gone.abort();
			letGo?.();
			article.classList.remove("has-large-view");
			for (const img of photos) for (const name of [
				"tabindex",
				"role",
				"aria-label"
			]) img.removeAttribute(name);
		};
	}
	//#endregion
	//#region src/lib/appPage.ts
	var article = document.querySelector("article");
	var files = JSON.parse(document.getElementById("local-files")?.textContent ?? "{}");
	function gone(media, { width, height, video }) {
		const line = document.createElement("div");
		line.className = "missing-file";
		line.textContent = `This ${video ? "video" : "photo"} is no longer on this device.`;
		const shape = String(width && height ? width / height : 4 / 3);
		line.style.aspectRatio = shape;
		media.closest(".gallery__item")?.style.setProperty("--ar", shape);
		media.replaceWith(line);
	}
	var local = [...article.querySelectorAll("img")].flatMap((img, i) => {
		const file = files[img.getAttribute("src") ?? ""];
		if (!file) return [];
		let media = img;
		if (file.video) {
			media = document.createElement("video");
			media.playsInline = true;
			if (img.title === "loop") media.autoplay = media.muted = media.loop = true;
			else media.controls = true;
			if (img.alt) {
				media.dataset.caption = img.alt;
				media.setAttribute("aria-label", img.alt);
			}
			media.src = `${img.src}#t=0.001`;
			img.replaceWith(media);
		} else if (i > 0) img.loading = "lazy";
		if (file.width && file.height) {
			media.setAttribute("width", String(file.width));
			media.setAttribute("height", String(file.height));
			media.style.setProperty("--ar", String(file.width / file.height));
			media.classList.add("sized");
		}
		return [{
			media,
			file
		}];
	});
	captions(article);
	for (const { media, file } of local) {
		const lost = () => media.isConnected && gone(media, file);
		if (file.missing) lost();
		else media.addEventListener("error", lost, { once: true });
	}
	postPhotos(article);
	var back = 0;
	new MutationObserver(() => {
		const isOpen = !!document.querySelector(".lightbox");
		if (isOpen === document.body.hasAttribute("data-covered")) return;
		document.body.toggleAttribute("data-covered", isOpen);
		clearTimeout(back);
		if (isOpen) document.body.style.padding = getComputedStyle(document.body).padding;
		else back = window.setTimeout(() => document.body.style.padding = "", 600);
		window.webkit?.messageHandlers.page?.postMessage({ isCovered: isOpen });
	}).observe(document.body, { childList: true });
	//#endregion
})();
