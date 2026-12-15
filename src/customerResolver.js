/**
 * Decide a cual contacto de la conversacion hay que quedarse para que
 * reciba el CSAT.
 *
 * Por que existe esto: durante bastante tiempo confiabamos ciegamente en
 * conversation.source.author.id. Eso funciona para conversaciones que
 * inicia el cliente, pero se rompe cuando la conversacion la inicia un
 * agente (mail saliente a varios destinatarios en To/Cc): ahi
 * source.author es el admin que escribio el mail, no matchea con ningun
 * contact_id de la conversacion, y el codigo terminaba marcando a TODOS
 * los contactos para remover -- el que sobrevivia era, por pura
 * casualidad, el ultimo del array (Intercom no deja borrar al ultimo
 * customer, error 422 "Last customer"), sin ninguna garantia de que
 * fuera el cliente real. Asi fue como en la conversacion "Diagnostico
 * Icafal" el CSAT le llego a Sergio Villavicencio (svillavicencio@vixonic.com,
 * dominio interno, solo estaba en Cc) en vez de a Constanza Santibanez
 * (csantibanezv@icafal.cl), que era la clienta real y quien de hecho
 * respondio la conversacion.
 */

function getInternalDomains() {
  return (process.env.INTERNAL_DOMAINS || '')
    .split(',')
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean);
}

function emailDomain(email) {
  return email ? email.split('@')[1]?.toLowerCase() || null : null;
}

function isInternalEmail(email, internalDomains) {
  const domain = emailDomain(email);
  // Matchea el dominio exacto y sus subdominios (mail.vixonic.com).
  return !!domain && internalDomains.some((d) => domain === d || domain.endsWith(`.${d}`));
}

const CONTACT_AUTHOR_TYPES = new Set(['user', 'lead', 'contact']);

/**
 * Devuelve el id del ultimo contacto (de la lista candidateIds) que hizo
 * algo en la conversacion (respondio, reabrio, agrego participantes...),
 * mirando conversation_parts. null si ninguno de ellos participo.
 */
function lastActiveContactId(conversationParts, candidateIds) {
  const candidates = new Set(candidateIds);
  const byContacts = (conversationParts || [])
    .filter((part) => CONTACT_AUTHOR_TYPES.has(part?.author?.type) && candidates.has(part.author.id))
    .sort((a, b) => (a.created_at || 0) - (b.created_at || 0));
  return byContacts.length ? byContacts[byContacts.length - 1].author.id : null;
}

/**
 * @param {Array<{id: string, type?: string, email?: string|null}>} participantsWithEmail
 * @param {string|undefined} originalAuthorId - conversation.source.author.id
 * @param {Array<object>} conversationParts - conversation.conversation_parts.conversation_parts
 * @returns uno de:
 *   { keepId, keepReason: 'single_external_contact' | 'source_author_external' | 'last_external_replier' }
 *   { ambiguous: true, reason: 'no_external_reply', candidates: [...] }
 *   { none: true, reason: 'no_external_contact' }
 *
 * Regla para varios externos: si source.author es uno de ellos (conversacion
 * iniciada por el cliente) se queda el. Si no (conversacion iniciada por un
 * agente), se queda el ultimo externo que actuo en la conversacion. Si
 * ningun externo respondio nunca, NO se elige a nadie: no se manda CSAT y
 * el Workflow deriva a revision humana (decision del 2026-12-15, caso KOF
 * 215475655440385: ningun cliente habia respondido).
 */
function resolveCustomerToKeep(participantsWithEmail, originalAuthorId, conversationParts = []) {
  const internalDomains = getInternalDomains();

  // Sin email (null) o email desconocido (undefined, fallo getContact) no
  // son candidatos: no podemos saber si son el cliente.
  const external = participantsWithEmail.filter(
    (p) => p.email && !isInternalEmail(p.email, internalDomains)
  );

  if (external.length === 1) {
    return { keepId: external[0].id, keepReason: 'single_external_contact' };
  }

  if (external.length > 1) {
    const externalIds = external.map((p) => p.id);

    if (externalIds.includes(originalAuthorId)) {
      return { keepId: originalAuthorId, keepReason: 'source_author_external' };
    }

    const lastReplierId = lastActiveContactId(conversationParts, externalIds);
    if (lastReplierId) {
      return { keepId: lastReplierId, keepReason: 'last_external_replier' };
    }

    return { ambiguous: true, reason: 'no_external_reply', candidates: externalIds };
  }

  return { none: true, reason: 'no_external_contact' };
}

module.exports = { getInternalDomains, isInternalEmail, resolveCustomerToKeep };
