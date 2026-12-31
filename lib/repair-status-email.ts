/**
 * Direct SendGrid repair-status email notification helper.
 * Replaces functions/src/index.ts (sendRepairStatusEmail Firestore trigger)
 * so status transitions in Next.js API routes notify customers without Cloud Functions.
 */

export interface RepairStatusEmailInput {
  rmsNumber: string
  customerEmail: string
  deviceModel?: string
  oldStatus?: string | null
  newStatus: string
  estimatedCompletionDate?: string | null
}

export interface RepairStatusEmailResult {
  sent: boolean
  skippedReason?: string
  error?: string
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export async function sendRepairStatusUpdateEmail(
  input: RepairStatusEmailInput
): Promise<RepairStatusEmailResult> {
  if (input.oldStatus && input.oldStatus === input.newStatus) {
    return { sent: false, skippedReason: 'status_unchanged' }
  }

  const email = input.customerEmail?.trim()
  if (!email) {
    return { sent: false, skippedReason: 'missing_customer_email' }
  }

  const apiKey = process.env.SENDGRID_API_KEY?.trim()
  if (!apiKey) {
    return { sent: false, skippedReason: 'sendgrid_not_configured' }
  }

  const fromEmail = process.env.SENDGRID_FROM_EMAIL?.trim() || 'repairs@displaycellpros.com'
  const rms = escapeHtml(input.rmsNumber)
  const deviceModel = escapeHtml(input.deviceModel || 'DisplayCell Device')
  const newStatus = escapeHtml(input.newStatus)
  const estimatedCompletion = escapeHtml(input.estimatedCompletionDate || '1-3 Business Days')
  const trackingUrl = `https://displaycellpros.com/order-tracking?rms=${encodeURIComponent(input.rmsNumber)}`

  const html = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e5e7eb; border-radius: 12px;">
      <div style="background-color: #0f172a; padding: 20px; text-align: center; border-radius: 8px 8px 0 0;">
        <h1 style="color: #ffffff; margin: 0; font-size: 20px;">Display &amp; Cell Pros Repair Status Update</h1>
      </div>
      <div style="padding: 24px; background-color: #ffffff;">
        <p style="font-size: 16px; color: #1e293b;">Hello,</p>
        <p style="font-size: 14px; color: #475569; line-height: 1.5;">
          The status of your repair request <strong>${rms}</strong> for device <strong>${deviceModel}</strong> has been updated.
        </p>
        <div style="background-color: #f8fafc; padding: 16px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #059669;">
          <p style="margin: 0; font-size: 12px; color: #64748b; text-transform: uppercase; font-weight: bold;">New Repair Status</p>
          <p style="margin: 4px 0 0 0; font-size: 18px; color: #047857; font-weight: bold;">${newStatus}</p>
        </div>
        <p style="font-size: 13px; color: #64748b;">
          <strong>Estimated Completion:</strong> ${estimatedCompletion}
        </p>
        <div style="margin-top: 28px; text-align: center;">
          <a href="${trackingUrl}" style="background-color: #059669; color: #ffffff; padding: 12px 24px; border-radius: 6px; text-decoration: none; font-weight: bold; font-size: 14px; display: inline-block;">
            Track Live Repair Progress
          </a>
        </div>
      </div>
      <div style="padding: 16px; background-color: #f1f5f9; text-align: center; font-size: 12px; color: #64748b; border-radius: 0 0 8px 8px;">
        Display &amp; Cell Pros LLC • Spokane, WA • Questions? Reply to this email or call (509) 508-5648.
      </div>
    </div>
  `

  try {
    const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        personalizations: [
          {
            to: [{ email }],
            subject: `[Display & Cell Pros] Repair Status Update for ${input.rmsNumber} (${input.deviceModel || 'Device'})`,
          },
        ],
        from: { email: fromEmail, name: 'Display & Cell Pros' },
        content: [{ type: 'text/html', value: html }],
      }),
    })

    if (!response.ok) {
      return { sent: false, error: `SendGrid HTTP ${response.status}` }
    }
    return { sent: true }
  } catch (err: unknown) {
    return { sent: false, error: err instanceof Error ? err.message : 'SendGrid request failed' }
  }
}
