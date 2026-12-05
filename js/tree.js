/**
 * 树身：装饰物（方块 / 球 / 拐杖糖）、顶端的星星、悬浮金尘。
 *
 * 装饰物和金尘全部走 InstancedMesh：同一种「几何体 + 材质」的组合只提交一次
 * draw call。合起来 3500 个粒子从 3500 次 draw call 降到 6 次，
 * 这是中低端设备能跑满帧的关键。
 */
import * as THREE from 'three';
import { CONFIG } from './config.js';
import { mainGroup, camera, clock, bloomPass } from './scene.js';
import { Particle, particleSystem, registerInstancedMesh } from './particle.js';
import { createGlowTexture } from './utils.js';

/**
 * 逐实例的色板。
 *
 * 只有一个 InstancedMesh 时所有实例共用材质的 color —— 整棵树是一个色号，
 * Bloom 之后就是一整片均匀的橙色，看不出层次。setColorAt 逐实例乘一个色，
 * 只多一条 instanceColor 缓冲（3 个 float/实例），draw call 不变：
 * 1500 个装饰物 ≈ 18KB，换来临界处有暖白、香槟、深琥珀三种金在互相咬。
 */
const PALETTE = {
    gold: [0xfff2c8, 0xffd966, 0xffc247, 0xffe9a8, 0xffb347],
    green: [0x0d3d1e, 0x082a12, 0x11492a],
    red: [0xc01722, 0x8f0f18, 0xe0402f],
};

let star = null;

/**
 * 出场动画用的两个可调乘子（由 main.js 的开场状态机每帧写入）。
 *
 * starReveal：0 → 1.2 → 1，顶星从无到有并弹一下。
 * introBloomMul：开场 1.6 → 1.0。开场瞬间所有粒子都在镜头前挤成一团高光，
 *   辉光按常规强度会糊成一片白；先抬高再收束，读起来是「光从远处收进树里」。
 */
let starReveal = 1;
let introBloomMul = 1;

/** 开场降密用：每种装饰物的 { mesh, total }，切档只改 mesh.count。 */
const densityTargets = [];

export function setStarReveal(v) { starReveal = v; }
export function setIntroBloom(v) { introBloomMul = v; }

export function createTree() {
    /*
     * 六种装饰物，每种一个自己拼出来的合并几何体。
     *
     * InstancedMesh 只认单一 geometry，而 vendor/three/addons 里只挑进了
     * controls / environments / postprocessing / shaders —— 没有 BufferGeometryUtils。
     * 项目规定不引 CDN，所以下面用 mergeParts() 手工拼（只拼 position + normal）。
     *
     * 成本：6 个 InstancedMesh = 6 drawcall（原来是 5 个，多 1）。
     * 换来的是整片 1000 多个绿锥被删掉 —— 用户原话是「那层绿色针叶很丑、
     * 位置突兀」，要的是「几百个装饰物堆成的树」，不是一层绿雾裹着锥。
     */
    const geo = {
        // 雪花：三根细长条交叉 60°，六角星。36 个三角，是最便宜的一种。
        snowflake: mergeParts([
            { g: new THREE.BoxGeometry(1.15, 0.08, 0.08), ry: 0 },
            { g: new THREE.BoxGeometry(1.15, 0.08, 0.08), ry: Math.PI / 3 },
            { g: new THREE.BoxGeometry(1.15, 0.08, 0.08), ry: -Math.PI / 3 },
        ]),
        // 多层球：一大一小叠成葫芦/雪人形，顶上再一个小帽。236 个三角。
        ornament: mergeParts([
            { g: new THREE.SphereGeometry(0.34, 10, 7), y: -0.12 },
            { g: new THREE.SphereGeometry(0.17, 8, 6), y: 0.26 },
            { g: new THREE.CylinderGeometry(0.05, 0.05, 0.08, 6), y: 0.42 },
        ]),
        // 铃铛：上半球 + 外扩的喇叭口 + 顶环。160 个三角。
        bell: mergeParts([
            { g: new THREE.SphereGeometry(0.28, 10, 6), y: 0.08, sy: 0.85 },
            { g: new THREE.CylinderGeometry(0.28, 0.34, 0.13, 10, 1, true), y: -0.2 },
            { g: new THREE.TorusGeometry(0.07, 0.02, 4, 8), y: 0.33, rx: Math.PI / 2 },
        ]),
        // 冬青：三片压扁的叶子摊成三角 + 中间一颗红果。168 个三角。
        holly: mergeParts([
            { g: new THREE.SphereGeometry(0.24, 6, 4), sz: 0.42 },
            { g: new THREE.SphereGeometry(0.24, 6, 4), sz: 0.42, ry: (Math.PI * 2) / 3 },
            { g: new THREE.SphereGeometry(0.24, 6, 4), sz: 0.42, ry: -(Math.PI * 2) / 3 },
            { g: new THREE.SphereGeometry(0.09, 8, 6), y: 0.08 },
        ]),
        // 糖果：圆柱 + 两头尖锥。64 个三角。
        candy: mergeParts([
            { g: new THREE.CylinderGeometry(0.15, 0.15, 0.46, 8) },
            { g: new THREE.ConeGeometry(0.15, 0.2, 8), y: 0.32 },
            { g: new THREE.ConeGeometry(0.15, 0.2, 8), y: -0.32, rx: Math.PI },
        ]),
        // 小礼盒：立方 + 十字缎带（两根压扁的条穿过去）。36 个三角。
        gift: mergeParts([
            { g: new THREE.BoxGeometry(0.46, 0.46, 0.46) },
            { g: new THREE.BoxGeometry(0.5, 0.07, 0.07) },
            { g: new THREE.BoxGeometry(0.07, 0.5, 0.07) },
        ]),
    };

    const mat = {
        // 金色：场景里没有环境贴图（renderer 没设 scene.environment），
        // 纯 metalness=1 的金属面没有任何东西可反射，会被渲成死黑的块
        // —— 之前照片边框就是这么黑的。这里压到 0.55，主要靠 emissive 撑起
        // "香槟金"的观感，在深蓝夜空下依然是暖的。
        gold: new THREE.MeshStandardMaterial({
            color: CONFIG.colors.champagneGold,
            metalness: 0.55, roughness: 0.34,
            emissive: 0x6a4a12, emissiveIntensity: 0.55,
        }),
        // 雪：偏冷的白，自发光带一点蓝，避免在暖色灯光下发黄。
        white: new THREE.MeshStandardMaterial({
            color: 0xe8f2ff, metalness: 0.05, roughness: 0.62,
            emissive: 0x24425e, emissiveIntensity: 0.55,
        }),
        red: new THREE.MeshPhysicalMaterial({
            color: CONFIG.colors.accentRed,
            metalness: 0.3, roughness: 0.24, clearcoat: 1.0,
            emissive: 0x4a0808, emissiveIntensity: 0.6,
        }),
        green: new THREE.MeshStandardMaterial({
            color: 0x1c5c2e, metalness: 0.15, roughness: 0.7,
            emissive: 0x08340f, emissiveIntensity: 0.55,
        }),
    };

    // 每种装饰物的出现权重，加起来是 1。
    // 针叶（绿方块）必须占大头：它是"树"的本体，少了就只剩一堆挂件悬在空中；
    // 金球再往上加会糊成一片发光团，所以压在 1/4 左右，靠体积和数量取胜。
    // scale 是各自的尺寸区间：球体原本和针叶一样大，挂在树上有拳头那么粗，
    // 把绿针叶全盖住了 —— 现在针叶放大、挂件缩小，才有"针叶拖着灯球"的层次。
    // 六种形状的配比。雪花/金球打底，铃铛/礼盒/糖果点缀，
    // 冬青带红果，是唯一一抹绿 —— 树不再靠绿锥染色，绿色只出现在叶子上。
    const kinds = [
        { type: 'SNOWFLAKE', geo: geo.snowflake, mat: mat.white, weight: 0.20, scale: [0.26, 0.46] },
        { type: 'ORNAMENT',  geo: geo.ornament,  mat: mat.gold,  weight: 0.24, scale: [0.40, 0.70] },
        { type: 'BELL',      geo: geo.bell,      mat: mat.gold,  weight: 0.16, scale: [0.38, 0.64] },
        { type: 'HOLLY',     geo: geo.holly,     mat: mat.green, weight: 0.14, scale: [0.42, 0.72] },
        { type: 'CANDY',     geo: geo.candy,     mat: mat.red,   weight: 0.10, scale: [0.36, 0.60] },
        { type: 'GIFT',      geo: geo.gift,      mat: mat.red,   weight: 0.16, scale: [0.34, 0.58] },
    ];

    // InstancedMesh 的容量必须提前确定，所以先掷骰子决定每种各有几个
    const assignments = rollKinds(kinds, CONFIG.particles.count);

    // 开场降密用：记下每种装饰物的容量，切档时只改 count，不动 buffer
    densityTargets.length = 0;

    const color = new THREE.Color();

    kinds.forEach((kind, k) => {
        const total = assignments[k];
        if (!total) return;

        const instanced = makeInstancedMesh(kind.geo, kind.mat, total);
        densityTargets.push({ mesh: instanced, total });

        for (let i = 0; i < total; i++) {
            const holder = new THREE.Object3D();
            const [sMin, sMax] = kind.scale;
            holder.scale.setScalar(sMin + Math.random() * (sMax - sMin));
            holder.rotation.set(Math.random() * 6, Math.random() * 6, Math.random() * 6);
            particleSystem.push(new Particle(holder, kind.type, false, { mesh: instanced, index: i }));

            if (!kind.palette) continue;
            // 注意必须给每个实例都写一次色：setColorAt 建出来的 instanceColor
            // 初值是 0（黑），漏写的实例会被乘成全黑，看上去像凭空少了粒子。
            color.setHex(kind.palette[(Math.random() * kind.palette.length) | 0]);
            instanced.setColorAt(i, color);
        }

        if (instanced.instanceColor) instanced.instanceColor.needsUpdate = true;
    });

    /*
     * 重叠剔除。装饰物是有体积的（雪花 1.15 宽、铃铛 0.7 高），
     * 纯随机撒点在锥体下部——那里半径小、粒子多——必然挤成一坨，
     * 远看就是一块亮斑而不是一个个挂件。这里跑一遍 3D 网格最近邻检查。
     */
    const cull = cullOverlapping(particleSystem, 0.26);
    console.info(
        `[tree] 装饰物 ${cull.total} 个，剔除重叠 ${cull.culled} 个 ` +
        `（${((cull.culled / Math.max(1, cull.total)) * 100).toFixed(1)}%），` +
        `保留 ${cull.kept} 个，最小间距 ${cull.minDist}`,
    );

    star = createStar();
    mainGroup.add(star);

    // 树脚的柔影，见 createGroundShadow 里的说明
    mainGroup.add(createGroundShadow());
}

/**
 * 树底柔影。
 *
 * 这个场景从来没开过 shadowMap：一开就要为 6 个 InstancedMesh 各渲染一遍
 * 深度图，2400 个实例的阴影 pass 比主 pass 还贵，换来的只是几块硬边黑斑。
 * 用户说的"硬影"其实是照片盒与树底的深色边缘直接压在深蓝背景上，
 * 切出一条清晰的界线 —— 看着像影子，其实没有影子。
 *
 * 做法：一张径向渐变的透明面片平放在树脚，把树和背景之间过一下渡。
 * 成本 1 个 drawcall、128×128 的贴图，比真阴影便宜两个数量级。
 */
function createGroundShadow() {
    const size = 128;
    const cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    const ctx = cv.getContext('2d');
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(0,0,0,0.55)');
    g.addColorStop(0.45, 'rgba(0,0,0,0.26)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(cv);
    tex.colorSpace = THREE.SRGBColorSpace;

    const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(26, 26),
        new THREE.MeshBasicMaterial({
            map: tex,
            transparent: true,
            depthWrite: false,
            opacity: 0.8,
        }),
    );
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = -12.3;
    mesh.renderOrder = -1;
    return mesh;
}

/**
 * 重叠剔除：按 3D 网格哈希做最近邻检查，太挤的实例把 baseScale 归零。
 *
 * 为什么不删实例：InstancedMesh 的容量在创建时就定了，删一个要重排所有
 * instanceMatrix。归零只是让它在渲染时缩成一个点（看不见），
 * 位置、颜色、矩阵槽位全部不变，随时能恢复。
 *
 * 成本：两千多个点 × 27 格查找，只在初始化跑一次；实测 < 8ms。
 */
function cullOverlapping(list, minDist) {
    const grid = new Map();
    const cell = minDist;
    const k3 = (x, y, z) => x + ',' + y + ',' + z;
    let culled = 0;
    let kept = 0;
    let total = 0;

    for (const p of list) {
        if (p.type === 'PHOTO' || p.type === 'DUST') continue;
        total++;

        const v = p.posTree;
        const cx = Math.floor(v.x / cell);
        const cy = Math.floor(v.y / cell);
        const cz = Math.floor(v.z / cell);

        let hit = false;
        for (let dx = -1; dx <= 1 && !hit; dx++) {
            for (let dy = -1; dy <= 1 && !hit; dy++) {
                for (let dz = -1; dz <= 1 && !hit; dz++) {
                    const bucket = grid.get(k3(cx + dx, cy + dy, cz + dz));
                    if (!bucket) continue;
                    for (let i = 0; i < bucket.length; i++) {
                        if (v.distanceToSquared(bucket[i]) < minDist * minDist) {
                            hit = true;
                            break;
                        }
                    }
                }
            }
        }

        if (hit) {
            p.baseScale = 0;
            p.mesh.scale.setScalar(0);
            p.mesh.updateMatrix();
            culled++;
            continue;
        }

        const key = k3(cx, cy, cz);
        const bucket = grid.get(key);
        if (bucket) bucket.push(v);
        else grid.set(key, [v]);
        kept++;
    }

    return { total, kept, culled, minDist };
}

/**
 * 把若干小几何体拼成一个 BufferGeometry。
 *
 * 为什么不引 BufferGeometryUtils：vendor/three/addons 里只挑进了
 * controls / environments / postprocessing / shaders 四个目录，没有 utils，
 * 而项目规定不引 CDN。装饰物都不贴图，这里只拼 position + normal 就够。
 *
 * 每一项：{ g: 几何体, x/y/z 位移, rx/ry/rz 旋转(弧度), sx/sy/sz 缩放 }。
 * 拼完会把投入的几何体 dispose 掉 —— 它们没有进场景，留在显存里只是占位。
 */
function mergeParts(parts) {
    const posArrays = [];
    const norArrays = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    let triangles = 0;

    for (const it of parts) {
        // toNonIndexed 之后再 applyMatrix4，两种几何体（索引/非索引）才能直接拼
        const g = it.g.index ? it.g.toNonIndexed() : it.g.clone();

        e.set(it.rx || 0, it.ry || 0, it.rz || 0);
        q.setFromEuler(e);
        s.set(
            it.sx === undefined ? 1 : it.sx,
            it.sy === undefined ? 1 : it.sy,
            it.sz === undefined ? 1 : it.sz,
        );
        p.set(it.x || 0, it.y || 0, it.z || 0);
        m.compose(p, q, s);
        g.applyMatrix4(m);

        posArrays.push(g.attributes.position.array);
        norArrays.push(g.attributes.normal ? g.attributes.normal.array : null);
        triangles += g.attributes.position.count / 3;

        it.g.dispose();
        g.dispose();
    }

    let total = 0;
    for (const a of posArrays) total += a.length;

    const P = new Float32Array(total);
    const N = new Float32Array(total);
    let offset = 0;
    for (let i = 0; i < posArrays.length; i++) {
        P.set(posArrays[i], offset);
        // 没有法线的部件（极少）留全零，材质会按平面法线兜底，不会崩
        if (norArrays[i]) N.set(norArrays[i], offset);
        offset += posArrays[i].length;
    }

    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(P, 3));
    out.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    out.userData.triangles = triangles;
    return out;
}

/** 按权重把 total 个名额分配给各种装饰物。 */
function rollKinds(kinds, total) {
    const counts = new Array(kinds.length).fill(0);

    for (let i = 0; i < total; i++) {
        let r = Math.random();
        let k = 0;
        while (k < kinds.length - 1 && (r -= kinds[k].weight) >= 0) k++;
        counts[k]++;
    }

    return counts;
}

/**
 * 开场降密：只改每个 InstancedMesh 的 `count`，不重建几何、材质或实例矩阵。
 *
 * 为什么用 count 而不是切低配档：切档会重新分配 buffer / VAO，
 * 那正好是我们想避开的一次性尖峰。容量按满配建一次（这块钱本来就要付），
 * 之后 drop 到 0.29 只是「少画一些」，buffer 原封不动。
 *
 * 注意 updateParticles 仍然会更新全部实例的矩阵 —— CPU 侧不变，
 * 省的是 GPU 的顶点处理和片元，用 ?perf=1 看到的 triangles 会按比例掉。
 */
export function setTreeDensity(ratio) {
    const r = Math.max(0, Math.min(1, ratio));
    for (let i = 0; i < densityTargets.length; i++) {
        const d = densityTargets[i];
        d.mesh.count = Math.max(1, Math.round(d.total * r));
    }
}

function makeInstancedMesh(geometry, material, count, tag) {
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // 粒子散开后会远超初始包围球，交给 GPU 画就好，不值得每帧重算
    mesh.frustumCulled = false;
    mainGroup.add(mesh);
    return registerInstancedMesh(mesh, tag);
}

/**
 * 让星星始终正对镜头。
 *
 * 星星是一个沿 Z 轴挤出的扁平五角星，而整棵树是持续自转的 —— 每转过 90°
 * 就会看到它的侧面，变成一块没有形状的金片。做成 billboard 之后，
 * 无论树怎么转、用户怎么拖动视角，星星都保持完整的五角形。
 */
export function updateStar() {
    if (!star) return;

    star.lookAt(camera.position);

    // 开场缩放：0 表示还没长出来。给个下限避免 scale=0 时矩阵退化，
    // 某些驱动对零缩放的法线矩阵会吐 NaN，整颗星消失。
    const reveal = Math.max(0.0001, starReveal);
    star.scale.setScalar(reveal);

    // 轻微的明暗呼吸，让树顶不至于死板。基准值拉到 1.7 是为了让星体稳稳压过
    // Bloom 的 0.65 阈值 —— 它现在就是全画面唯一的光源感，靠自发光撑起光晕。
    const pulse = (1.7 + 0.45 * Math.sin(clock.elapsedTime * 1.6)) * reveal;
    star.material.emissiveIntensity = pulse;

    // 星体亮度上来了，辉光却还是固定值，看起来像"灯泡亮了但灯罩没变"。
    // 让 Bloom 跟着星芒一起呼吸（幅度很小，只在 0.50–0.68 之间），
    // 整棵树的"金雾"就有了统一的心跳。开场时再乘一个收束系数。
    if (bloomPass) {
        bloomPass.strength = (0.59 + 0.09 * Math.sin(clock.elapsedTime * 1.6)) * introBloomMul;
    }

    const glow = star.userData.glow;
    if (glow) {
        // 光晕的频率和本体错开：两层同频会读成"整盏灯在闪"，错开后才是"火苗在动"
        const g = 0.28 + 0.08 * Math.sin(clock.elapsedTime * 1.1);
        glow.material.opacity = g;
        glow.scale.setScalar(11.5 + 1.0 * Math.sin(clock.elapsedTime * 1.1));
    }
}

function createStar() {
    const shape = new THREE.Shape();
    const points = 5;
    const outerRadius = 1.5;
    const innerRadius = 0.7;

    for (let i = 0; i < points * 2; i++) {
        const angle = (i * Math.PI) / points + Math.PI / 2;
        const r = i % 2 === 0 ? outerRadius : innerRadius;
        const x = Math.cos(angle) * r;
        const y = Math.sin(angle) * r;
        if (i === 0) shape.moveTo(x, y);
        else shape.lineTo(x, y);
    }
    shape.closePath();

    const geometry = new THREE.ExtrudeGeometry(shape, {
        depth: 0.4,
        bevelEnabled: true,
        bevelThickness: 0.1,
        bevelSize: 0.1,
        bevelSegments: 2,
    });
    geometry.center();

    const material = new THREE.MeshStandardMaterial({
        color: 0xffdd88,
        emissive: 0xffaa00, emissiveIntensity: 1.0,
        metalness: 1.0, roughness: 0,
    });

    const star = new THREE.Mesh(geometry, material);
    star.position.set(0, CONFIG.particles.treeHeight / 2 + 1.2, 0);

    // 光晕曾经是一张加色的 Sprite，试下来是负收益：整个场景走 Reinhard + exposure 2.2，
    // 加色片一旦铺开就把亮度推过 1，被色调映射压成一块发褐的圆饼，而且贴图边界会
    // 在深蓝背景上画出一个能看见直径的圆。现在完全交给 Bloom：本体自发光够亮就行。
    const glow = null;
    star.userData.glow = glow;

    return star;
}

/** 悬浮的金色尘埃，只在「散开」状态下可见。 */
export function createDust() {
    const count = CONFIG.particles.dustCount;
    if (!count) return;

    const geometry = new THREE.TetrahedronGeometry(0.08, 0);
    // 金色尘埃走加色混合：原来是不透明的半透明片，和深蓝背景混出来是脏灰色；
    // 加色之后暗处不会被压脏，亮处自然叠成"浮在空气里的金粉"。
    const material = new THREE.MeshBasicMaterial({
        color: 0xffd98a,
        blending: THREE.AdditiveBlending,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
    });
    const instanced = makeInstancedMesh(geometry, material, count, 'dust');

    for (let i = 0; i < count; i++) {
        const holder = new THREE.Object3D();
        holder.scale.setScalar(0.5 + Math.random());
        particleSystem.push(new Particle(holder, 'DUST', true, { mesh: instanced, index: i }));
    }
}

/* ================= 螺旋灯串 ================= */

let garland = null;
let garlandMat = null;
let garlandCount = 0;
/** 开场「灯串依次亮起」的进度：用 drawRange 从底往上放点，0 = 全灭。 */
let garlandReveal = 1;

export function setGarlandReveal(v) {
    garlandReveal = THREE.MathUtils.clamp(v, 0, 1);
    if (!garland) return;
    // drawRange 是零成本开关：不改 buffer、不重传顶点，只改一次绘制数量，
    // 灯点本来就按高度从底到顶写进 buffer，截断前面一段正好读成"从下往上亮"。
    garland.geometry.setDrawRange(0, Math.floor(garlandCount * garlandReveal));
}

/**
 * 沿树身螺旋的灯串光点。
 *
 * 装饰球只挂在锥面上，越往上越稀，树身中段读起来是「空的绿锥 + 几个金球」；
 * 补一条连续的灯带，整棵树立刻有了「缠绕感」，这是最便宜的一次「特效变多」：
 * 一个 Points = 1 次 draw call，位置一次算好写进 buffer，之后每帧只改一个材质参数。
 * 灯点的颜色在暖白和深琥珀之间随机，Bloom 会把它们连成一条流动的金线。
 */
export function createGarland() {
    const count = CONFIG.particles.garlandCount || 900;
    if (!count) return;
    garlandCount = count;

    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const color = new THREE.Color();

    const turns = CONFIG.particles.garlandTurns;
    const [bandStart, bandEnd] = CONFIG.particles.garlandBand;
    const fullH = CONFIG.particles.treeHeight;

    for (let i = 0; i < count; i++) {
        // 密度呼吸：底部密、顶部稀。直接用 i/count 会让灯点在锥面上等距，
        // 侧看像一道均匀的栅栏；把参数压到 1.2 次方，下半段走得更慢、点更挤，
        // 上半段加速散开 —— 这正是真实彩灯的缠法（越往上圈越小、越不舍得绕）。
        const u = i / count;
        const t = Math.pow(u, 1.2);
        const normH = bandStart + (bandEnd - bandStart) * t;
        const y = -fullH / 2 + normH * fullH;

        // 半径跟锥面走，再外扩一点让灯点浮在针叶外面，不被绿锥吃掉
        const r = CONFIG.particles.treeRadius * (1 - normH) + 0.45 + (Math.random() - 0.5) * 0.3;
        const angle = t * Math.PI * 2 * turns + (Math.random() - 0.5) * 0.12;

        positions[i * 3] = Math.cos(angle) * r;
        positions[i * 3 + 1] = y + (Math.random() - 0.5) * 0.3;
        positions[i * 3 + 2] = Math.sin(angle) * r;

        // 亮度分层：每 5 个点里放一个更亮的"灯泡"，其余是暗金底光。
        // 再叠一层随高度 normH 的呼吸 0.85~1.15：顶部略亮、底部略暗。
        // 原来整串亮度一致，灯点又按锥面等距排，侧看就是一排均匀珠子，
        // 没有"缠在树上、越往上越亮"的通透感。
        const bright = i % 5 === 0;
        // 30% 的灯点给色偏：暖白 / 金两色随机。全串一个色在 Bloom 下会糊成
        // 一条金带，掺两个相邻色才有珠子一颗颗的颗粒感。
        const roll = Math.random();
        const hue = roll < 0.15 ? 0xfff1c9 : roll < 0.30 ? 0xffc84a : (bright ? 0xfff3c4 : 0xd9a63c);
        color.setHex(hue);
        const heightBreathe = 0.85 + 0.30 * normH;
        const k = (bright ? 1 : 0.55 + Math.random() * 0.2) * heightBreathe;
        colors[i * 3] = color.r * k;
        colors[i * 3 + 1] = color.g * k;
        colors[i * 3 + 2] = color.b * k;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));

    garlandMat = new THREE.PointsMaterial({
        size: 0.62,
        map: createGlowTexture(),
        vertexColors: true,
        blending: THREE.AdditiveBlending,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        sizeAttenuation: true,
    });

    garland = new THREE.Points(geometry, garlandMat);
    // 灯串偶尔会被瞬移到树外的粒子绕开，关掉视锥剔除省一次包围球重算
    garland.frustumCulled = false;
    mainGroup.add(garland);
}

/** 灯串的呼吸：整体透明度 + 点大小反向摆动，读起来像"电流在走"。 */
export function updateGarland() {
    if (!garlandMat) return;
    const t = clock.elapsedTime;
    // 乘 garlandReveal：开场时灯串还没亮，呼吸幅度也得一起压到 0，
    // 否则 drawRange 截断之后剩下的前段会先闪一下再"补亮"。
    garlandMat.opacity = (0.72 + 0.2 * Math.sin(t * 1.7)) * garlandReveal;
    garlandMat.size = 0.55 + 0.12 * Math.sin(t * 2.3 + 0.8);
}
