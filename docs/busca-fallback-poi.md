# Segunda fonte de lugares para a busca

Avaliação feita na #223 (dezembro de 2026). Nenhuma fonte foi adotada. Este documento serve para a decisão.

## Problema

A busca usa o Photon, que indexa o OpenStreetMap. Um lugar que não está no OSM, como o prédio comercial "Sky Corporate" em Uberlândia, não volta na consulta regional. Só a busca ampla responde, com homônimos na Índia e nos EUA. A #223 passou a mostrar a distância de cada resultado, avisa no app quando nada é perto e impede o copiloto de traçar rota para outro país a partir de um pedido local. Achar o lugar certo exige outra base de POIs.

## Como o fallback entraria

Só quando a consulta regional do Photon volta vazia. Nesse caso a busca já espera a ampla (até o timeout de 10 s), então uma chamada ao fallback em paralelo com a ampla não aumenta a latência das buscas que acham resultado perto. As buscas comuns medidas na #223 (hospital, rodoviária, shopping, parque) acham resultado regional e não chamariam o fallback.

## Opções

| Fonte | Custo | Termos relevantes | Privacidade |
| --- | --- | --- | --- |
| Overture Maps Places | Grátis. Custo de infraestrutura para importar e indexar (dezenas de milhões de lugares no mundo) | CDLA Permissive 2.0 e Apache 2.0 conforme a fonte; atribuição. Não contém dados do OSM | Roda no nosso servidor; nada sai |
| Foursquare OS Places | Grátis. Mesmo custo de importação | Apache 2.0 com atribuição; acesso pelo Hugging Face com cadastro | Roda no nosso servidor; nada sai |
| Foursquare Places API | 10 mil chamadas Pro por mês grátis; depois US$ 15 por mil (tabela oficial, com divergência entre páginas) | Conta e cartão; ler regras de cache | Texto buscado e posição vão para a Foursquare |
| TomTom Search | 2.500 requisições por dia grátis | Cache só pelo tempo dos cabeçalhos da resposta, segundo resumos de terceiros; termos oficiais não lidos | Texto e posição vão para a TomTom |
| HERE Geocoding and Search | 30 mil transações por mês grátis no Base Plan | Geocodificação permanente fora do Base Plan; cartão exigido | Texto e posição vão para a HERE |
| Mapbox Search Box | 500 a 2.500 sessões por mês grátis, conforme o preço vigente | Resultado só para uso temporário; guardar posição exige contato com vendas. A documentação lista cobertura de EUA, Canadá e Europa, sem o Brasil. Não testado em Uberlândia, porque exige conta | Texto e posição vão para a Mapbox |
| Google Places (Text Search Pro) | 5 mil por mês grátis; depois US$ 32 por mil | `place_id` pode ser guardado sem prazo; latitude e longitude, por até 30 dias corridos. Proíbe usar as coordenadas em análise de ponto em polígono | Texto e posição vão para o Google |

Os números das APIs pagas mudam com frequência e algumas páginas se contradizem. Conferir na página oficial antes de decidir.

## Recomendação

1. Não adotar API paga agora. Toda API comercial manda o texto buscado e a posição do usuário a mais um terceiro, o que exige atualizar `docs/privacidade.md`, e cria conta com cartão.
2. Se o fallback for necessário, testar primeiro um dataset aberto (Overture Places ou FSQ OS Places) recortado para o Brasil, num índice próprio. Não tem custo por consulta, não manda dado para fora e funciona no self-host. Antes, conferir se "Sky Corporate" e outros prédios comerciais que faltam no OSM aparecem nesses datasets.
3. Cadastrar no OSM os lugares que faltam resolve o caso pontual e beneficia o Photon público.

## Fontes

- [Google Maps Platform: mudanças de preço de março de 2025](https://developers.google.com/maps/billing-and-pricing/march-2025)
- [Google Maps Platform: termos específicos dos serviços](https://cloud.google.com/maps-platform/terms/maps-service-terms)
- [Foursquare: preços](https://foursquare.com/pricing/)
- [Foursquare Open Source Places](https://docs.foursquare.com/data-products/docs/fsq-places-open-source)
- [TomTom: preços](https://developer.tomtom.com/pricing)
- [HERE: Base Plan](https://developers.here.com/plans)
- [Mapbox: preços](https://www.mapbox.com/pricing/)
- [Mapbox: Search Box API](https://docs.mapbox.com/api/search/search-box/)
- [Google: políticas da Places API](https://developers.google.com/maps/documentation/places/web-service/policies)
- [Overture Maps: guia de Places](https://docs.overturemaps.org/guides/places)
