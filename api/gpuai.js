import { handleGpuAiApiRequest } from '../deploy/gpu-ai/gpuaiProvisioner.mjs';

export default async function handler(req, res) {
  return handleGpuAiApiRequest(req, res);
}
