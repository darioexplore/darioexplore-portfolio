// Issues short-lived Vercel Blob client-upload tokens (admin only).
// Files go browser -> Blob directly, so size isn't capped by the function body limit.
import { handleUpload } from '@vercel/blob/client'

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end()
  try {
    const result = await handleUpload({
      body: req.body,
      token: process.env.DELIVERY_READ_WRITE_TOKEN, // Singapore store (closest to Bali)
      request: req,
      onBeforeGenerateToken: async (pathname, clientPayload) => {
        if (!process.env.ADMIN_PASSWORD || clientPayload !== process.env.ADMIN_PASSWORD) {
          throw new Error('Unauthorized')
        }
        if (!pathname.startsWith('delivery/')) throw new Error('Bad path')
        return {
          allowedContentTypes: ['image/*', 'video/*'],
          maximumSizeInBytes: 20 * 1024 ** 3,
          addRandomSuffix: true, // makes every URL unguessable
        }
      },
    })
    return res.json(result)
  } catch (e) {
    return res.status(e.message === 'Unauthorized' ? 401 : 400).json({ error: e.message })
  }
}
