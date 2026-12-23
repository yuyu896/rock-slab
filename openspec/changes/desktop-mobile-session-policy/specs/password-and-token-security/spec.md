## MODIFIED Requirements

### Requirement: 修改密码后轮换 Token
系统 SHALL 在用户成功修改密码时使该账号此前签发的所有电脑端和移动端 Token 立即失效，并为执行修改的当前客户端类型签发新 Token。系统 MUST 返回新 Token，使当前客户端可以更新本地凭证；其他客户端下次请求 MUST 重新登录。

#### Scenario: 修改密码撤销另一客户端会话并保留当前端
- **GIVEN** 用户同时拥有有效电脑端和移动端会话
- **WHEN** 用户在电脑端成功修改密码
- **THEN** 原电脑端令牌和移动端令牌均失效
- **AND** 响应包含一个新的电脑端令牌
- **AND** 电脑端更新凭证后保持登录，移动端下次请求返回 401

#### Scenario: 修改密码后使用任一旧 Token
- **WHEN** 用户成功修改密码后使用任何修改前签发的电脑端或移动端令牌请求 API
- **THEN** 系统 SHALL 返回 401 Unauthorized
