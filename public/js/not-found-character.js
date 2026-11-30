(() => {
    'use strict';

    const stage = document.querySelector('.character-stage');
    if (!stage) return;
    const canvas = stage.querySelector('canvas');
    const control = stage.querySelector('.character-control');
    const playback = stage.querySelector('.character-playback');
    const ctx = canvas.getContext('2d');
    if (!ctx || !window.Path2D) return;

    const width = 640, height = 384, headroom = 84;
    const paths = new Map();
    const ink = '#392f29', hair = '#3e302a', skin = '#edaf78', shadow = '#cb8051';
    function path(d, fill, stroke, weight = 2) {
        if (!paths.has(d)) paths.set(d, new Path2D(d));
        const shape = paths.get(d);
        if (fill) { ctx.fillStyle = fill; ctx.fill(shape); }
        if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = weight; ctx.stroke(shape); }
    }
    function oval(x, y, rx, ry, fill) {
        ctx.beginPath();
        ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
        ctx.fillStyle = fill;
        ctx.fill();
    }
    function shrub(x, y, size) {
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(size, size);
        path('M-24 0Q-24 -12 -14 -11Q-17 -24 -6 -20Q0 -35 9 -24Q20 -29 19 -17Q34 -19 30 -5L27 0Z', '#87a77b');
        path('M-14 0Q-8 -13 0 -10Q7 -23 14 -13Q23 -15 25 0Z', '#628865');
        path('M1 0Q3 -9 11 -17M3 -5L-2 -9', null, '#527556', 1.4);
        ctx.restore();
    }
    function landscape() {
        oval(324, 268, 274, 5, '#edf0e8');
        path('M434 263Q443 237 450 207Q453 185 464 183Q482 181 486 218L494 264Z', '#f1f1e9');
        path('M478 264Q466 246 475 199L489 103Q492 79 513 66Q528 56 539 66Q553 79 559 110L581 251L574 265Z', '#e5e8df');
        path('M519 67Q538 55 546 83L563 163L579 253L570 263L537 263L525 204L532 136Z', '#d5dbd1');
        path('M490 198L500 158L503 121M534 176L541 193L538 206', null, '#c9d0c6', 2);
        path('M69 264L85 227L100 198Q105 191 114 196L128 213L135 250L132 264Z', '#e1e5dc');
        path('M101 198L114 197L131 221L135 259L121 264L115 235Z', '#d2d9cd');
        path('M65 196Q53 192 61 184L76 180L123 177Q146 178 151 183L145 194Q137 199 120 198Z', '#dce1d7');
        path('M63 191L93 193L148 186L143 194L123 198L70 197Z', '#c9d2c5');
        path('M87 173L83 165Q80 159 89 151L103 149L113 158L108 172Z', '#e5e8df');
        shrub(67, 264, .83);
        shrub(173, 265, .38);
        shrub(462, 265, .62);
        shrub(577, 265, .34);
        path('M33 266Q83 264 135 266M508 267L584 266M154 270L169 270', null, '#c9cfc2', 1.6);
        oval(145, 263, 5, 2.5, '#bbc5b7');
        oval(552, 268, 4, 1.5, '#aeb9ab');
    }

    function leg(side, crouch, spread, kick, glow) {
        ctx.save(); ctx.scale(side, 1);
        const hipY = -54 + 36 * crouch;
        const kneeX = 21 + 25 * crouch + 29 * spread;
        const kneeY = -30 - 13 * spread - 19 * kick + 15 * crouch;
        const footX = 23 + 45 * spread + 13 * kick;
        const footY = -7 + 4 * spread - 33 * kick;
        const legLine = new Path2D();
        legLine.moveTo(18, hipY); legLine.lineTo(kneeX, kneeY); legLine.lineTo(footX, footY);
        ctx.strokeStyle = ink; ctx.lineWidth = 18; ctx.stroke(legLine);
        ctx.strokeStyle = skin; ctx.lineWidth = 14; ctx.stroke(legLine);
        if (glow) { ctx.strokeStyle = '#ffeab0'; ctx.lineWidth = 5; ctx.stroke(legLine); }
        ctx.translate(footX, footY); ctx.rotate(-.38 * spread + .42 * kick);
        path('M-7 -3Q-4 -7 3 -6L8 -2Q19 -2 20 4Q20 7 14 7L-3 7Q-9 7 -7 -3Z', skin, ink, 2);
        path('M11 2L12 6M6 2L7 5', null, shadow, 1.4);
        ctx.restore();
    }

    function tunic() {
        path('M-38 -126Q-37 -141 -17 -144L12 -149Q25 -147 38 -132L28 -107Q25 -84 43 -55L47 -42L33 -44L29 -36L16 -43L10 -36L-2 -43L-11 -36L-19 -44L-29 -38L-34 -46L-43 -43Q-44 -62 -36 -84Z', '#e7a347', ink, 2.8);
        path('M-33 -120Q-25 -136 -13 -140L-2 -140Q-21 -121 -22 -100L-23 -81L-34 -50L-42 -46Q-43 -64 -35 -86Z', '#f4bc65');
        path('M24 -130L35 -133L28 -107Q26 -82 44 -48L36 -50L30 -43Q13 -65 14 -85Q16 -109 24 -130Z', '#c38439');
        path('M-25 -112L-16 -109L-20 -99L-26 -101ZM2 -123L10 -120L6 -109L0 -113ZM-3 -89Q3 -93 9 -85L4 -78L-2 -80ZM-30 -66L-21 -69L-19 -61L-26 -56ZM17 -60L24 -62L29 -55L23 -51Z', '#835635');
        path('M-37 -90Q-8 -82 27 -93L29 -86Q0 -76 -37 -82Z', '#664b35', ink, 1.5);
        path('M-8 -85L1 -85L3 -79L-7 -78Z', '#e2ba70', '#67482b', 1.4);
    }

    function head(lookX, lookY, effort, attention) {
        ctx.save();
        ctx.translate(0, -140);
        if (!reduced.matches) ctx.rotate(lookX * .105 - attention * .045 - effort * .08);
        ctx.translate(0, 140);
        path('M-41 -162Q-53 -182 -42 -207Q-46 -212 -35 -212Q-35 -224 -22 -223Q-14 -234 -4 -229Q13 -235 23 -221Q37 -223 42 -210Q55 -203 48 -191Q50 -173 38 -160Z', hair, ink, 2.8);
        path('M-37 -205Q-26 -220 -13 -216M-6 -221Q4 -224 13 -217M28 -214Q37 -211 38 -207', null, '#715344', 2.8);
        path('M14 -222L27 -230Q26 -236 31 -236Q35 -237 36 -232Q42 -232 42 -228Q42 -222 35 -223L20 -216Q18 -210 14 -213Q9 -212 9 -217Q9 -221 14 -222Z', '#f9ead0', '#694d39', 2);
        oval(-40, -171, 9, 11, ink); oval(-40, -171, 7, 9, skin);
        oval(40, -172, 9, 11, ink); oval(40, -172, 7, 9, skin);
        path('M-39 -190Q-30 -208 -13 -202Q-8 -196 1 -199Q13 -205 24 -201L38 -192L40 -178Q43 -150 22 -139Q-5 -126 -30 -146Q-40 -156 -39 -176Z', skin, ink, 2.5);
        path('M-38 -193Q-30 -211 -15 -207Q-5 -202 3 -207Q-3 -194 -17 -195Q-28 -195 -35 -181Z', hair);
        const blink = effort > .72;
        for (const x of [-15, 14]) {
            if (blink) {
                ctx.save(); ctx.translate(x, -177);
                path('M-8 2Q-1 -5 8 1', null, ink, 2.8);
                ctx.restore();
            } else {
                oval(x, -178, 9.2, 9.7, '#ffefce');
                oval(x + lookX * 3.4, -177 + lookY * 2.2, 4.1, 5.3, '#302b27');
                oval(x + lookX * 3.4 - 1.1, -179 + lookY * 2.2, 1.2, 1.3, '#fffdf7');
            }
        }
        path('M-26 -188Q-19 -194 -9 -189', null, hair, 4.4);
        ctx.save(); ctx.translate(0, -3 * attention);
        path('M7 -192Q16 -198 24 -193', null, hair, 4.4);
        ctx.restore();
        path('M-37 -167Q-30 -157 -22 -162Q-14 -169 -4 -161Q4 -167 13 -163Q25 -154 35 -169L39 -175Q46 -151 32 -140L34 -134L23 -135Q16 -120 1 -126L-5 -120L-12 -126Q-29 -124 -34 -138L-41 -137Q-47 -152 -39 -174Z', '#4a352d', ink, 2.5);
        path('M-24 -141Q-19 -133 -12 -134M15 -134Q21 -136 24 -143', null, '#725145', 2);
        path('M-4 -181Q-6 -171 -12 -168Q-11 -162 -1 -162Q6 -162 8 -168', '#f1b57f', '#b37850', 1.8);
        if (blink) oval(0, -148, 4.4, 6, '#2a2421');
        else path('M-8 -151Q0 -145 9 -151', null, '#fae1b8', 2.3);
        ctx.restore();
    }

    function strokeArm(hand, side, glow) {
        // Rounded double strokes keep the elbow and wrist joined as the hands move.
        const arm = new Path2D();
        arm.moveTo(side * 34, -123);
        arm.lineTo(hand.elbowX, hand.elbowY);
        arm.lineTo(hand.x, hand.y);
        ctx.strokeStyle = ink; ctx.lineWidth = 16; ctx.stroke(arm);
        ctx.strokeStyle = skin; ctx.lineWidth = 11.5; ctx.stroke(arm);
        if (glow) { ctx.strokeStyle = '#ffeab0'; ctx.lineWidth = 4; ctx.stroke(arm); }
        ctx.save();
        ctx.translate(hand.x, hand.y);
        ctx.scale(-side, 1);
        oval(0, 0, 6.5, 5.4, ink); oval(0, 0, 5.1, 4.1, skin);
        ctx.restore();
    }

    function cable(tip, side) {
        ctx.beginPath();
        ctx.moveTo(side === -1 ? 122 : 528, 265);
        ctx.bezierCurveTo(320 + side * 122, 266, tip.x + side * 20, 267, tip.x, tip.y);
        ctx.strokeStyle = '#414a41'; ctx.lineWidth = 3.2; ctx.stroke();
    }

    function plug(tip, side, angle) {
        ctx.save(); ctx.translate(tip.x, tip.y); ctx.rotate(angle); ctx.scale(-side, 1);
        path('M-3 -4L8 -4L10 -2L14 -2L14 2L10 2L8 4L-3 4Z', '#45544b', ink, 1.7);
        path('M14 0L20 0', null, '#b87942', 3.3);
        ctx.restore();
    }

    function spark(x, y, strength) {
        ctx.save(); ctx.translate(x, y); ctx.scale(strength, strength);
        path('M-3 -3L2 -21L4 -10L14 -15L8 -4L19 -2L8 2L12 12L2 6L-5 18L-5 6L-17 9L-10 1L-20 -4Z', '#ffda74', '#b97827', 1.6);
        path('M-5 -3L2 -9L1 -3L7 -2L1 3L-3 7L-2 2Z', '#fff9dc');
        ctx.restore();
    }

    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let x = 0, y = 0, targetX = 0, targetY = 0;
    let pointing = false, focused = false, attention = 0;
    let elapsed = 0, frame = 0, lastTime = null;
    let paused = false, steadySpark = false, stillTimer;
    const clamp = value => Math.max(-1, Math.min(1, value));
    const ease = t => t * t * (3 - 2 * t);
    const loopSeconds = 11.2;

    // Timing in seconds, measured against the original clip. The two hands
    // act independently: lift one end, inspect the other, then bring them together.
    // Each arm key is [time, wrist x/y, elbow x/y, plug rotation].
    const leftArm = [
        [0,-35,-47,-50,-85,-.4], [.35,-52,-30,-51,-77,-.6],
        [2.05,-52,-30,-51,-77,-.6], [2.46,-91,-111,-64,-82,-1.1],
        [2.9,-77,-137,-63,-88,-1.5], [3.16,-92,-96,-72,-73,-.7],
        [3.55,-52,-30,-51,-77,-.55], [4.8,-52,-30,-51,-77,-.55],
        [5.23,-20,-134,-54,-104,-.4], [6.49,-20,-134,-54,-104,-.4],
        [6.80,-12,-141,-49,-110,0], [7.04,-111,-95,-75,-111,0],
        [8.07,-111,-95,-75,-111,0], [8.41,-95,-153,-74,-148,0],
        [8.78,-46,-28,-66,-77,-.5], [10.00,-46,-28,-66,-77,-.5],
        [10.44,-35,-47,-50,-85,-.4], [11.2,-35,-47,-50,-85,-.4]
    ];
    const rightArm = [
        [0,35,-47,51,-85,.4], [.40,27,-235,66,-199,1.35],
        [1.20,27,-235,66,-199,1.35], [1.55,32,-188,76,-183,.93],
        [2.98,32,-188,76,-183,.93], [3.36,35,-172,66,-155,.72],
        [3.64,30,-149,61,-127,.5], [4.80,30,-149,61,-127,.5],
        [5.23,20,-134,54,-104,.4], [6.49,20,-134,54,-104,.4],
        [6.80,12,-141,49,-110,0], [7.04,111,-95,75,-111,0],
        [8.07,111,-95,75,-111,0], [8.41,95,-153,74,-148,0],
        [8.78,46,-28,66,-77,.5], [10.00,46,-28,66,-77,.5],
        [10.44,35,-47,51,-85,.4], [11.2,35,-47,51,-85,.4]
    ];
    // [time, torso lean, crouch, elevation, leg spread, leading-leg kick].
    const body = [
        [0,0,0,0,0,0], [.38,-.20,0,0,0,0], [1.25,-.20,0,0,0,0],
        [1.61,-.27,0,0,0,0], [2.90,-.25,0,0,0,0], [3.58,-.19,0,0,0,0],
        [4.80,-.19,0,0,0,0], [5.24,0,0,0,0,0], [6.55,0,0,0,0,0],
        [6.77,.02,.12,0,0,0], [7.04,0,0,87,1,0], [8.03,0,0,87,1,0],
        [8.42,-.04,0,106,.75,1], [8.58,.03,0,66,.48,.65],
        [8.82,0,1,0,0,0], [9.06,0,.93,0,0,0], [10.03,0,.93,0,0,0],
        [10.42,0,0,0,0,0], [11.2,0,0,0,0,0]
    ];
    function sample(keys, t) {
        const index = keys.findIndex(key => key[0] >= t);
        if (index <= 0) return keys[index === 0 ? 0 : keys.length - 1].slice(1);
        const a = keys[index - 1], b = keys[index];
        const f = ease((t - a[0]) / (b[0] - a[0]));
        return b.slice(1).map((end, i) => a[i + 1] + (end - a[i + 1]) * f);
    }
    function armAt(keys, t) {
        const [x, y, elbowX, elbowY, angle] = sample(keys, t);
        return { x, y, elbowX, elbowY, angle };
    }
    function ramp(t, start, end) {
        return ease(Math.max(0, Math.min(1, (t - start) / (end - start))));
    }

    function draw(time) {
        frame = 0;
        const delta = lastTime === null ? 0 : Math.max(0, time - lastTime);
        lastTime = time;
        if (!paused && !reduced.matches) elapsed = (elapsed + delta / 1000) % loopSeconds;
        const follow = reduced.matches ? 1 : 1 - Math.exp(-delta / 72);
        x += (targetX - x) * follow;
        y += (targetY - y) * follow;
        const interest = pointing || focused ? 1 : 0;
        attention += (interest - attention) * follow;
        const t = reduced.matches ? (steadySpark ? 6.8 : 0) : elapsed;
        const [lean, crouch, lift, spread, kick] = sample(body, t);
        const glow = ramp(t, 6.87, 7.06) * (1 - ramp(t, 8.00, 8.21));
        const flash = steadySpark ? 1 : ramp(t, 6.65, 6.80) * (1 - ramp(t, 6.89, 7.04));
        const tilt = lean + (reduced.matches ? 0 : x * .052);
        const feetY = 265 - lift;
        const hipY = -51 + crouch * 36;
        const torsoHeight = 1 - crouch * .46;
        const left = armAt(leftArm, t), right = armAt(rightArm, t);
        const relax = 1 - ramp(t, 5, 6.7) + ramp(t, 10, 10.6);
        left.y -= attention * 8 * relax;
        function cableEnd(hand, side) {
            const localY = (hand.y + 51) * torsoHeight;
            const heldX = 320 + hand.x * Math.cos(tilt) - localY * Math.sin(tilt);
            const heldY = feetY + hipY + hand.x * Math.sin(tilt) + localY * Math.cos(tilt);
            const dropped = ramp(t, 6.86, side < 0 ? 7.12 : 7.33) * (1 - ramp(t, 8.90, 9.48));
            // The right lead briefly catches on the tunic during the second kick.
            const snag = side > 0 ? ramp(t, 8.06, 8.37) * (1 - ramp(t, 8.50, 8.85)) : 0;
            const angle = hand.angle * (1 - dropped);
            return {
                x: heldX + side * 8 * Math.cos(angle) + (320 + side * 51 - heldX) * dropped - 38 * snag,
                y: heldY + side * 8 * Math.sin(angle) + (262 - heldY) * dropped - (lift + 47) * snag,
                angle
            };
        }
        const leftEnd = cableEnd(left, -1), rightEnd = cableEnd(right, 1);
        ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
        ctx.clearRect(0, 0, width, height);
        ctx.translate(0, headroom);
        ctx.lineJoin = ctx.lineCap = 'round';
        landscape();
        oval(320, 266, 48 - lift * .19, 3.5 - lift * .014, '#ced4c6');
        cable(leftEnd, -1);
        ctx.save(); ctx.translate(320, feetY);
        if (glow > 0) {
            ctx.shadowColor = 'rgba(247,192,64,' + glow + ')';
            ctx.shadowBlur = 8 * canvas.width / width;
        }
        leg(-1, crouch, spread, kick * .22, glow > .45);
        leg(1, crouch, spread, kick, glow > .45);
        ctx.translate(0, hipY); ctx.rotate(tilt);
        ctx.save(); ctx.scale(1, torsoHeight); ctx.translate(0, 51);
        tunic();
        if (glow > 0) {
            ctx.globalAlpha = glow;
            path('M0 -135L0 -49M-17 -117Q0 -109 17 -117M-18 -107Q0 -99 18 -107M-16 -97Q0 -90 16 -97M-13 -64L0 -55L14 -64', null, '#ffeab0', 4);
            ctx.globalAlpha = 1;
        }
        ctx.restore();
        ctx.save(); ctx.translate(0, 140 - 89 * torsoHeight);
        head(x + lean * .9, y, flash + glow, attention);
        if (glow > 0) {
            ctx.globalAlpha = glow * .93;
            path('M-24 -179Q-24 -198 0 -198Q25 -198 25 -179Q24 -166 12 -162L10 -153L-10 -153L-13 -162Q-24 -165 -24 -179Z', '#fff1c4');
            oval(-10,-178,5.7,7,hair); oval(10,-178,5.7,7,hair);
            path('M0 -171L-3 -165L3 -165Z', hair);
            ctx.globalAlpha = 1;
        }
        ctx.restore();
        ctx.restore();
        cable(rightEnd, 1);
        plug(leftEnd, -1, leftEnd.angle); plug(rightEnd, 1, rightEnd.angle);
        ctx.save(); ctx.translate(320, feetY + hipY); ctx.rotate(tilt);
        ctx.scale(1, torsoHeight); ctx.translate(0,51);
        strokeArm(left, -1, glow > .45); strokeArm(right, 1, glow > .45);
        if (flash > 0) spark(0, -143, flash);
        ctx.restore();
        if ((!reduced.matches && !paused) ||
            Math.abs(targetX - x) + Math.abs(targetY - y) + Math.abs(interest - attention) > .002) invalidate();
    }

    function invalidate() {
        if (!frame && !document.hidden) frame = window.requestAnimationFrame(draw);
    }
    function resize() {
        const rect = stage.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.round(rect.width * dpr));
        const h = Math.max(1, Math.round(rect.height * (height / 300) * dpr));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        invalidate();
    }
    function syncPlayback() {
        playback.hidden = reduced.matches;
        playback.setAttribute('aria-pressed', String(paused));
        playback.title = paused ? 'استئناف الحركة' : 'إيقاف الحركة مؤقتًا';
    }
    function motionPreferenceChanged() {
        clearTimeout(stillTimer);
        elapsed = 0; lastTime = null; steadySpark = false;
        syncPlayback();
        invalidate();
    }
    function connectWires() {
        if (reduced.matches) {
            clearTimeout(stillTimer);
            steadySpark = true;
            stillTimer = window.setTimeout(() => { steadySpark = false; invalidate(); }, 650);
        } else {
            elapsed = 0; lastTime = null; paused = false;
            syncPlayback();
        }
        invalidate();
    }
    function track(event) {
        if (event.pointerType === 'touch') return;
        pointing = true;
        const rect = control.getBoundingClientRect();
        targetX = clamp(2 * (event.clientX - rect.left) / rect.width - 1);
        targetY = clamp(2 * (event.clientY - rect.top) / rect.height - 1);
        invalidate();
    }
    control.addEventListener('pointerenter', track);
    control.addEventListener('pointermove', track);
    function leave() { pointing = false; targetX = targetY = 0; invalidate(); }
    control.addEventListener('pointerleave', leave);
    control.addEventListener('pointercancel', leave);
    control.addEventListener('focus', () => {
        focused = control.matches(':focus-visible');
        invalidate();
    });
    control.addEventListener('blur', () => { focused = false; invalidate(); });
    control.addEventListener('click', connectWires);
    playback.addEventListener('click', () => {
        paused = !paused; lastTime = null; syncPlayback(); invalidate();
    });
    reduced.addEventListener('change', motionPreferenceChanged);
    document.addEventListener('visibilitychange', () => {
        lastTime = null;
        if (document.hidden) { cancelAnimationFrame(frame); frame = 0; }
        else resize();
    });
    if (window.ResizeObserver) new ResizeObserver(resize).observe(stage);
    window.addEventListener('resize', resize);
    // Moving between displays can change DPR without changing the CSS box.
    function watchResolution() {
        window.matchMedia('(resolution: ' + window.devicePixelRatio + 'dppx)').addEventListener('change', () => {
            resize(); watchResolution();
        }, { once: true });
    }
    watchResolution();
    stage.querySelector('picture').hidden = true;
    canvas.hidden = control.hidden = false;
    syncPlayback();
    resize();
})();
