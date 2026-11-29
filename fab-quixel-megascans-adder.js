
(async () => {
  // ==========================================
  // FAB - QUIXEL MEGASCANS
  // ADIÇÃO REAL À BIBLIOTECA
  // ==========================================

  const CFG = {
    DRY_RUN: false,
    DELAY_MS: 1000,
    PAGE_DELAY_MS: 500,
    RETRIES: 4,
    PAGE_SIZE: 100,
    SELLER: "Quixel Megascans"
  };

  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  const stats = {
    pages: 0,
    scanned: 0,
    owned: 0,
    pending: 0,
    added: 0,
    failed: 0,
    skipped: 0
  };

  window.QX_STATS = stats;
  window.QX_STOP = false;

  const log = (...args) => console.log("[Quixel Fab]", ...args);

  const getCookie = name => {
    const entry = document.cookie
      .split("; ")
      .find(item => item.startsWith(name + "="));

    return entry
      ? decodeURIComponent(entry.substring(name.length + 1))
      : null;
  };

  const csrf = getCookie("fab_csrftoken");

  if (!csrf) {
    console.error("Cookie fab_csrftoken não encontrado.");
    return;
  }

  async function get(url) {
    const target = new URL(url, location.origin);

    if (target.origin !== location.origin) {
      throw new Error("URL externa bloqueada.");
    }

    for (let attempt = 1; attempt <= CFG.RETRIES; attempt++) {
      const response = await fetch(target.href, {
        method: "GET",
        credentials: "include",
        headers: { Accept: "application/json" }
      });

      if (response.status === 429) {
        log("Limite atingido. Aguardando 60 segundos...");
        await sleep(60000);
        continue;
      }

      if (!response.ok) {
        throw new Error("GET HTTP " + response.status);
      }

      return response.json();
    }

    throw new Error("Máximo de tentativas excedido.");
  }

  async function getOwned(ids) {
    const params = new URLSearchParams();
    ids.forEach(id => params.append("listing_ids", id));

    const result = await get(
      "/i/users/me/listings-states?" + params.toString()
    );

    if (!Array.isArray(result)) {
      throw new Error("Resposta inesperada da biblioteca.");
    }

    return new Set(
      result
        .filter(item => item.acquired === true)
        .map(item => item.uid)
    );
  }

  async function getFreeOffer(uid) {
    const listing = await get(
      "/i/listings/" + encodeURIComponent(uid)
    );

    const licenses = listing.licenses || [];

    const freeLicense = licenses.find(license => {
      const price = license.priceTier?.price ?? license.price;

      return (
        license.isFree === true ||
        license.priceTier?.isFree === true ||
        (price !== undefined && Number(price) === 0)
      );
    });

    return freeLicense?.offerId || null;
  }

  async function addToLibrary(uid, offerId) {
    const body = new FormData();
    body.append("offer_id", offerId);

    for (let attempt = 1; attempt <= CFG.RETRIES; attempt++) {
      const response = await fetch(
        "/i/listings/" + encodeURIComponent(uid) + "/add-to-library",
        {
          method: "POST",
          credentials: "include",
          headers: { "X-CsrfToken": csrf },
          body
        }
      );

      if (response.status === 429) {
        log("Limite atingido. Aguardando 60 segundos...");
        await sleep(60000);
        continue;
      }

      if (!response.ok) {
        throw new Error("Aquisição HTTP " + response.status);
      }

      return true;
    }

    return false;
  }

  function buildSearchUrl() {
    const params = new URLSearchParams({
      seller: CFG.SELLER,
      is_free: "1",
      sort_by: "-firstPublishedAt",
      count: String(CFG.PAGE_SIZE)
    });

    return "/i/listings/search?" + params.toString();
  }

  log("Iniciando adição de assets...");
  log("Modo real ativado.");

  let url = buildSearchUrl();
  const processed = new Set();

  try {
    while (url && !window.QX_STOP) {
      stats.pages++;

      const data = await get(url);
      const items = data.results || [];

      if (!items.length) break;

      const uniqueItems = items.filter(item => {
        if (!item.uid || processed.has(item.uid)) return false;
        processed.add(item.uid);
        return true;
      });

      stats.scanned += uniqueItems.length;

      const owned = new Set();

      for (let i = 0; i < uniqueItems.length; i += 50) {
        const batch = uniqueItems.slice(i, i + 50);
        const result = await getOwned(batch.map(item => item.uid));
        result.forEach(id => owned.add(id));
      }

      const missing = uniqueItems.filter(item => !owned.has(item.uid));

      stats.owned += uniqueItems.length - missing.length;
      stats.pending += missing.length;

      log(
        `Página ${stats.pages}: ${uniqueItems.length} encontrados |`,
        `${missing.length} não adquiridos.`
      );

      for (const item of missing) {
        if (window.QX_STOP) break;

        try {
          const offerId = await getFreeOffer(item.uid);

          if (!offerId) {
            stats.skipped++;
            log("IGNORADO:", item.title, "- sem oferta gratuita confirmada");
            continue;
          }

          const success = await addToLibrary(item.uid, offerId);

          if (success) {
            stats.added++;
            log("ADICIONADO:", item.title);
          } else {
            stats.failed++;
            log("FALHA:", item.title);
          }

          await sleep(CFG.DELAY_MS);

        } catch (error) {
          stats.failed++;
          console.error("Erro:", item.title, error.message);
        }
      }

      const next = data.next ?? null;

      if (!next) {
        url = null;
      } else {
        const nextUrl = new URL(next, location.origin);

        if (nextUrl.origin !== location.origin) {
          throw new Error("URL externa bloqueada.");
        }

        url = nextUrl.pathname + nextUrl.search;
      }

      log("ESTATÍSTICAS:", { ...stats });

      await sleep(CFG.PAGE_DELAY_MS);
    }

    log("PROCESSAMENTO ENCERRADO:", { ...stats });

  } catch (error) {
    console.error("ERRO GERAL:", error);
    log("ESTATÍSTICAS FINAIS:", { ...stats });
  }

  if (window.QX_STOP) {
    log("EXECUÇÃO INTERROMPIDA:", { ...stats });
  }
})();
