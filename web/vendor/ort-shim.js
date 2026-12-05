// onnxruntime-web 官方只提供 ESM/UMD 两种入口；为了让 web-audio-separation 的 ESM 版本
// 能直接用，这里把先加载的 UMD 包（vendor/ort.all.min.js，挂到全局 ort）桥接成命名导出。
// 用法固定：先 <script> 加载 ort.all.min.js，再动态 import 分离库，顺序不能反。

const ort = typeof window !== 'undefined' ? window.ort : globalThis.ort;

if (!ort) {
  throw new Error('onnxruntime-web 未加载：请先加载 vendor/ort.all.min.js');
}

export const env = ort.env;
export const InferenceSession = ort.InferenceSession;
export const Tensor = ort.Tensor;
export default ort;
