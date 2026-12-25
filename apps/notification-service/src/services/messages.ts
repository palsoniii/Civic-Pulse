import type { ComplaintCreatedPayload, StatusChangedPayload } from "@civicpulse/shared-types";

/** What to write for an event, or null when it is only shown in the app. */
export function messageFor(eventType: string, payload: unknown): { subject: string; text: string } | null {
    switch (eventType) {
        case "user.registered":
            return {
                subject: "Welcome to CivicPulse",
                text: "Welcome! Your account is ready. You can now report civic issues.",
            };

        case "complaint.created": {
            const { complaint_id, category } = payload as ComplaintCreatedPayload;
            return {
                subject: `CivicPulse - Complaint #${complaint_id.slice(0, 8)} Received`,
                text: `Your complaint has been received. Category: ${category}. We will keep you updated.`,
            };
        }

        case "complaint.status_changed": {
            const { complaint_id, from_status, to_status } = payload as StatusChangedPayload;
            const id = complaint_id.slice(0, 8);
            return to_status === "RESOLVED"
                ? {
                      subject: "CivicPulse - Your Complaint Has Been Resolved",
                      text: `Your complaint #${id} has been resolved. Thank you for reporting.`,
                  }
                : {
                      subject: `CivicPulse - Complaint Status Updated to ${to_status}`,
                      text: `Your complaint #${id} has been updated from ${from_status} to ${to_status}.`,
                  };
        }

        default:
            return null;
    }
}
