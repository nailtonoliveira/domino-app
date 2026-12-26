import { InMemoryRepository } from './memory.js';
import { runRepositoryContractTests } from './repository.contract.js';

runRepositoryContractTests('InMemoryRepository', () => new InMemoryRepository());
