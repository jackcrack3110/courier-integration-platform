import { Router } from 'express';
import { prisma } from '../../db/prisma';
import { getSupportedCouriers } from '../../couriers/registry';

export const healthRouter = Router();

healthRouter.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok', couriers: getSupportedCouriers() });
});

healthRouter.get('/health/ready', async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({ status: 'ready' });
  } catch {
    res.status(503).json({ status: 'not_ready' });
  }
});
