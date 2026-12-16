# Etapa 5 — Sincronização
## Contrato inicial (5.1)
- Editor local permanece independente de autenticação e rede.
- Nenhum dado local existente será associado automaticamente à conta: seleção e consentimento explícitos.
- Metadados de sincronização e fila devem ser separados por usuário e workspace; nunca armazenar tokens.
- Reconciliação em três vias (local, remoto, última base confirmada); divergências exigem decisão humana. Ausência remota não prova exclusão: confirmar tombstones e paginação antes de reconciliar.
- Escritas remotas devem usar versão esperada, sem upsert cego; criação com UUID estável e confirmação antes de repetir.
- Projetos e produtos primeiro; códigos e arquivos em operações dependentes. Upload explícito, hash, compensação de falhas e URLs assinadas.
- Logout cancela operações pendentes em memória; fila persistida não pode ser executada por outra identidade.
- Dados locais atuais são compartilhados pelo perfil do navegador: não importar dados privados da nuvem nesse armazenamento sem isolamento por conta.
## Estado
Modelo puro de reconciliação e chave de escopo adicionados com testes. Ainda não conectado à interface, IndexedDB ou API. Próximo passo: armazenamento isolado e transporte autenticado com controle de versão. Nenhuma migração ou upload nesta subetapa.

## Transporte e sessão
Fila separada por identidade, transporte REST com atualização condicional por versão e vínculo à sessão pessoal. Logout e expiração invalidam os transportes. CI inclui os testes de sincronização explicitamente. Ainda não há execução de fila, armazenamento privado de registros locais ou interface de sincronização.

## Registros locais vinculados à conta
Banco de sincronização v2 preserva a fila e adiciona registros por escopo. Preparação explícita grava registro e operação na mesma transação. Isolamento lógico, não criptografia. Ainda não há executor: múltiplas operações para um registro exigem coalescência ou snapshots imutáveis antes de envio. Testes de transações reais e integração com sessão/interface pendentes.

## Executor inicial
Novos jobs incluem snapshot imutável. Executor manual de atualizações condicionais mantém falhas e bloqueia operações dependentes. Jobs antigos sem snapshot e criações ficam pendentes. Resposta perdida após escrita pode exigir reconciliação manual; não há garantia de exactly-once. Ainda não ligado à interface ou sessão; exclusão, criação, leitura/importação e testes reais pendentes.

## Criação e recuperação
Criação por UUID estável sem upsert. Após falha, leitura confirma somente estado desejado com versão esperada e registro não excluído; não comprova autoria da operação. Divergências ficam pendentes. Testes simulados; integração de interface e validação real ainda pendentes.

## Consulta na interface
Conta autenticada pode consultar os primeiros 50 projetos ou produtos pessoais. Somente leitura, sem importação automática; resultados limpos no logout. Paginação adicional, envio pela interface, mídia e validação real pendentes.

## Envio manual inicial
Interface permite preparar cópia de projeto salvo ou produto (somente códigos principais), com confirmação individual, e executar fila explicitamente. Criação somente, sem atualização automática de registros existentes. Fotos, aliases, importação e testes reais da interface pendentes. Dados locais continuam intactos.

## Download isolado
Paginação de 50 registros e download explícito para armazenamento por conta, com validação de workspace e versão e add sem sobrescrita. Visualização de registros baixados na conta; ainda não disponíveis no editor legado compartilhado pelo perfil do navegador. Fotos e testes reais pendentes.

## Transporte de mídia inicial
Bucket privado, caminho por workspace/produto/papel/hash, upload sem upsert, limite cliente 10 MiB, download autenticado com verificação de tamanho e SHA-256. Sessão revoga transporte. Ainda sem registro de metadados, versões, validação de assinatura binária, interface ou testes reais; não habilitar upload ao usuário antes de tratar objetos órfãos.

## Metadados de mídia
Registro explícito em product_assets, consulta paginada, versão e parent_asset_id informados pelo chamador. Repetição após falha confirma metadados idênticos por storage_path, sem sobrescrever. Upload e registro não são transação única: ainda é necessário journal persistente e reconciliação de órfãos. Não habilitado na interface.

## Fila persistente de mídia
Banco v3 adiciona mediaJobs por escopo; Blob e metadados persistem até confirmação de objeto e registro. Repetição usa caminho por hash e registro idempotente. Sem exclusão automática de órfãos, sem garantia contra concorrência entre abas, sem alocação automática de versão. Teste simulado do executor; IndexedDB real e interface pendentes.

## Interface experimental de mídia
Produtos remotos exibem fotos paginadas, seleção explícita de arquivos originais e envio manual da fila. Download verificado para arquivo do usuário. Não importa fotos no catálogo legado, não aloca versões automaticamente, não elimina órfãos. Requer validação de navegador e serviço antes de merge.

## Cópia explícita para editor local
Registros baixados podem ser copiados mediante aviso de que o perfil local é compartilhado. Projetos recebem novo ID; produtos passam pela validação e detecção de conflitos do catálogo. Não há vínculo bidirecional automático, aliases ou fotos nesta cópia. Recarregar editor após salvar alterações locais. Validação E2E pendente.

## Entrega da Etapa 5
A revisão de conflitos compara o snapshot pendente e o registro remoto. A resolução usa a versão exibida como condição de escrita. Fotos recebem versão por produto e papel no PostgreSQL. A recuperação dentro do produto verifica tamanho, assinatura e SHA-256 antes de registrar o objeto existente. A migração `20261216171933_editor_media_recovery.sql` e o teste com duas contas temporárias foram executados no PAPADOG.

## Início da Etapa 6
A conta abre no espaço pessoal e pode selecionar uma equipe da qual a pessoa já participa. A mudança fecha transportes do espaço anterior, limpa a visualização e usa a conta autenticada e o espaço escolhido nas chaves das filas locais. As permissões de leitura e escrita continuam aplicadas pelo RLS. Criação de equipes, convites e administração de membros ainda pendentes.

### Gestão de equipes
Em **Conta e equipe**, crie uma equipe ou aceite um convite com a conta destinatária. O proprietário pode gerar um código para um e-mail, alterar o papel de um membro ou removê-lo. Compartilhe o código diretamente. Ele expira após sete dias, só pode ser usado uma vez e exige uma conta com o e-mail confirmado. Gerar outro código para o mesmo e-mail substitui o anterior. Os papéis são leitor, editor e administrador. A gestão de membros fica a cargo do proprietário da equipe.

A migração `20261216172917_editor_team_management.sql` contém as operações da equipe. O teste de integração opcional em `supabase/tests/papadog.mjs` cria e remove dados temporários. Execute com `EDITOR_TEST_SERVICE_ROLE` no ambiente do processo e com o PAPADOG configurado no editor.
