# Chef — PWA: przepisy, grafik tygodnia, wspólna lista zakupów

Czysty HTML/CSS/JS (bez budowania), Supabase (logowanie, baza, RLS, Realtime), IndexedDB + kolejka offline.

## Struktura

```
index.html              wejście aplikacji
manifest.webmanifest    instalacja na ekranie głównym
sw.js                   praca offline (pamięć plików)
css/app.css             wygląd: papier + przekładki
js/config.js            ← TU wklejasz adres i klucz Supabase
js/app.js               start, logowanie, dom, nawigacja
js/screens.js           ekrany zakładek
js/db.js                lokalna baza (IndexedDB) + kolejka zmian
js/sync.js              synchronizacja z Supabase (push, pull, realtime)
js/ui.js                drobne narzędzia interfejsu, ikony
icons/                  ikony aplikacji
```

## Wdrożenie (pierwszy raz)

1. **Supabase → klucze**: w projekcie kliknij **Connect** (góra ekranu) → skopiuj *Project URL* i klucz *publishable* (albo *anon*). Wklej do `js/config.js`.
2. **GitHub → nowe repozytorium** `chef-app`, **Public** → *Add file → Upload files* → przeciągnij **zawartość** folderu (nie sam folder) → *Commit changes*.
3. **GitHub → Settings → Pages** → *Source: Deploy from a branch* → *Branch: main*, folder */ (root)* → *Save*. Po 1–2 min adres: `https://<login>.github.io/chef-app/`.
4. **Supabase → Authentication → URL Configuration**:
   - *Site URL*: `https://<login>.github.io/chef-app/`
   - *Redirect URLs* → *Add URL*: `https://<login>.github.io/chef-app/**`

## Aktualizacje

Podmień zmienione pliki w repozytorium (*Upload files* nadpisuje). Przy większych zmianach podbij `VERSION` w `sw.js` — telefony pokażą „Jest nowa wersja → Odśwież”.

## Bezpieczeństwo

Klucz publishable/anon jest publiczny z założenia — dostęp do danych pilnuje RLS w bazie (każdy widzi tylko swój dom). Nigdy nie wklejaj klucza *secret* / *service_role*.
