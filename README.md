# Nyt riittää – automaattisesti päivittyvä tilastosivu

Staattinen sivu (`index.html`) lukee luvut tiedostosta `data.json`. GitHub Actions ajaa joka aamu skriptin
`scripts/update-data.mjs`, joka hakee uudet luvut ja tallentaa `data.json`:n, jos jokin muuttui.

## Käyttöönotto
1. Luo GitHub-repo ja lisää nämä tiedostot sellaisenaan (myös `.github`-kansio).
2. Settings → Pages → Deploy from branch → `main` / root. Sivu näkyy osoitteessa `https://<käyttäjä>.github.io/<repo>/`.
3. Actions → "Päivitä luvut" → Run workflow, ja tarkista lokista, mitkä mittarit onnistuivat (✓ / ✗).
4. Oma domain (nytriittää.fi) asetetaan Pages-asetuksissa. Ääkkösdomainin DNS-nimi on punycode-muodossa.

## Mistä luvut tulevat
| Mittari | Haku |
| --- | --- |
| Työttömyysaste, työllisyysaste | StatFin, tyti 135z (automaattinen) |
| Julkinen velka / BKT | StatFin, jyev 12sy (automaattinen) |
| Konkurssit, 12 kk summa | StatFin, kony 13fb (automaattinen) |
| Lapsiköyhyys, pienituloisten osuus ja määrä | StatFin, tjt 128j (automaattinen) |
| Hyvätuloisten raja (palkkojen 9. desiili) | StatFin, pra 15au (automaattinen 2024–, vuosi 2023 käsin) |
| Elinajanodote | StatFin, kuol 12am (automaattinen) |
| Palkansaajien reaaliansiot, vuosimuutos | StatFin, ati 14un (vuodet) ja 14um (uusin neljännes) (automaattinen) |
| Kotitalouksien reaalitulot, vuosimuutos | StatFin, tjt 11wh (automaattinen) |
| Terveyskeskuksen lääkärille yli viikon odottaneet | THL Sotkanet, indikaattori 6411 (automaattinen) |
| Valtionvelka | valtionvelka.fi-etusivun teksti (automaattinen, hauras) |
| Pitkäaikaistyöttömät, lomautetut, toimeentulotuki, asunnottomat, hoitojonot | käsin `data.json`iin |

Skripti valitsee taulukon muuttujat tekstin perusteella. Jos Tilastokeskus muuttaa taulukkoa, skripti kirjoittaa
lokiin virheen ja säilyttää vanhan luvun, eikä sivu rikkoudu. Käsin päivitettävät luvut muokataan suoraan
`data.json`iin (`baseline`, `latest`, `source`).

Paikallinen testi: `node scripts/update-data.mjs` ja `npx serve .` (sivu tarvitsee palvelimen, koska se hakee data.json:n).

## Ehdotuslomake (Form.taxi)
Sivun alalaidassa on ehdotuslomake. Viestit välittää Form.taxi (Itävalta, ilmaistaso 3 lomaketta ja 40 viestiä kuukaudessa).
1. Luo tili osoitteessa https://form.taxi ja vahvista sähköpostisi.
2. Luo uusi lomake ja aseta ilmoitusten vastaanottajaksi oma osoitteesi. Osoite tallentuu vain Form.taxin asetuksiin.
3. Kopioi lomakkeen lähetysosoite ja liitä se `index.html`:n kohtaan `data-endpoint="LIITÄ_FORM_TAXI_OSOITE_TÄHÄN"`.
4. Ota Form.taxin asetuksista roskapostisuoja käyttöön ja lähetä testiviesti.

Sivun oma roskapostisuoja: piilotettu ansakenttä ja 3 sekunnin minimiaika ennen lähetystä.
Sähköpostiosoitettasi ei ole missään sivun tiedostossa. Tarkista tietosuojaselosteen säilytysaika ennen julkaisua.
