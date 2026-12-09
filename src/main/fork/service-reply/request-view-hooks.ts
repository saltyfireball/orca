// Fork hooks for bot-request-view.ts (FORK.md "Service replies", "Card routing"). That upstream file
// sits at max-lines, so its fork names come through one namespace import (BAD-1640).
export { isCardChatSubject } from '../../../shared/fork/card-routing'
export { serviceAnswerRoute, serviceRequestSenderName, type FromService } from './service-reply-to'
